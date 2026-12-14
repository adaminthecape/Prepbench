import { z } from 'zod';
import { createRegistry, defineTool, type ToolContext } from '../llm/tools/index.js';
import {
	InterviewStageSchema,
	QuestionFeedbackSchema,
	RubricScoreSchema,
	type InterviewSession,
} from './schemas.js';

export interface InterviewToolContext extends ToolContext {
	session: InterviewSession;
	now: () => string;
}

export const recordQuestionFeedbackTool = defineTool({
	name: 'record_question_feedback',
	description:
		'Record structured feedback and a 1-5 score for the interview question the candidate just answered.',
	schema: z.object({
		questionIndex: z.number().int().min(0).describe('Zero-based index of the question.'),
		question: z.string().min(1).describe('The question that was asked.'),
		score: z.number().min(1).max(5).describe('Score from 1 (weak) to 5 (exceptional).'),
		strengths: z.array(z.string()).default([]).describe('What the candidate did well.'),
		gaps: z.array(z.string()).default([]).describe('What was missing or could be stronger.'),
		suggestedFraming: z
			.string()
			.default('')
			.describe('A concise example of how the candidate could frame a stronger answer.'),
	}),
	async run(args, ctx: InterviewToolContext) {
		const feedback = QuestionFeedbackSchema.parse(args);
		const existingIdx = ctx.session.questionFeedback.findIndex(
			(item) => item.questionIndex === feedback.questionIndex,
		);
		if (existingIdx >= 0) {
			ctx.session.questionFeedback[existingIdx] = feedback;
		} else {
			ctx.session.questionFeedback.push(feedback);
			ctx.session.questionFeedback.sort((a, b) => a.questionIndex - b.questionIndex);
		}
		return { ok: true, recordedQuestionIndex: feedback.questionIndex, score: feedback.score };
	},
});

export const advanceQuestionTool = defineTool({
	name: 'advance_question',
	description:
		'Advance the interview to the next question or stage after the candidate finishes answering.',
	schema: z.object({
		nextQuestionIndex: z
			.number()
			.int()
			.min(0)
			.describe('Zero-based index of the next question.'),
		nextStage: InterviewStageSchema.describe('Stage of the interview.'),
	}),
	async run(args, ctx: InterviewToolContext) {
		const maxIdx = Math.max(0, ctx.session.targetQuestions - 1);
		const followUpsUsed = Math.max(
			0,
			ctx.session.turns.filter(
				(t) =>
					t.role === 'interviewer' &&
					t.questionIndex === ctx.session.currentQuestionIndex,
			).length - 1,
		);

		let nextIndex = Math.min(args.nextQuestionIndex, maxIdx);
		let nextStage = args.nextStage;
		if (
			nextStage === 'follow_up' &&
			nextIndex <= ctx.session.currentQuestionIndex &&
			followUpsUsed >= 2
		) {
			nextIndex = Math.min(ctx.session.currentQuestionIndex + 1, maxIdx);
			nextStage = nextIndex >= maxIdx ? 'wrap_up' : 'core';
		}

		ctx.session.currentQuestionIndex = nextIndex;
		ctx.session.currentStage = nextStage;
		return {
			ok: true,
			currentQuestionIndex: ctx.session.currentQuestionIndex,
			currentStage: ctx.session.currentStage,
		};
	},
});

export const completeInterviewTool = defineTool({
	name: 'complete_interview',
	description:
		'Finalize the interview and save the overall scorecard once all questions are complete.',
	schema: z.object({
		overallScore: z.number().min(0).max(100).describe('Overall interview score from 0 to 100.'),
		summary: z.string().min(1).describe('2-4 sentence executive summary of performance.'),
		topStrengths: z.array(z.string()).default([]),
		topImprovements: z.array(z.string()).default([]),
		rubricScores: z.array(RubricScoreSchema).default([]),
	}),
	async run(args, ctx: InterviewToolContext) {
		ctx.session.scorecard = {
			overallScore: Math.round(args.overallScore),
			summary: args.summary,
			topStrengths: args.topStrengths,
			topImprovements: args.topImprovements,
			rubricScores: args.rubricScores,
			completedAt: ctx.now(),
		};
		ctx.session.status = 'completed';
		ctx.session.currentStage = 'wrap_up';
		return { ok: true, status: 'completed', overallScore: ctx.session.scorecard.overallScore };
	},
});

export const INTERVIEW_TOOL_REGISTRY = createRegistry<InterviewToolContext>([
	recordQuestionFeedbackTool,
	advanceQuestionTool,
	completeInterviewTool,
]);
