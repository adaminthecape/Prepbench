import { z } from 'zod';

export const InterviewStageSchema = z.enum(['intro', 'core', 'follow_up', 'wrap_up']);
export type InterviewStage = z.infer<typeof InterviewStageSchema>;

export const SenioritySchema = z.enum(['junior', 'mid', 'senior', 'staff']);
export type Seniority = z.infer<typeof SenioritySchema>;

export const SessionStatusSchema = z.enum(['in_progress', 'completed']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const RubricDimensionSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string().min(1),
	weight: z.number().min(0.1).max(10).default(1),
});
export type RubricDimension = z.infer<typeof RubricDimensionSchema>;

export const InterviewTemplateSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	category: z.string().min(1),
	description: z.string().min(1),
	role: z.string().min(1),
	seniority: SenioritySchema,
	questionCount: z.number().int().min(1).max(15),
	durationMinutes: z.number().int().min(5).max(120),
	systemInstructions: z.string().min(1),
	rubric: z.array(RubricDimensionSchema).min(1),
	starterQuestions: z.array(z.string().min(1)).default([]),
	builtIn: z.boolean().default(false),
});
export type InterviewTemplate = z.infer<typeof InterviewTemplateSchema>;

export const InterviewTurnSchema = z.object({
	id: z.string().min(1),
	role: z.enum(['interviewer', 'candidate', 'hint']),
	content: z.string(),
	timestamp: z.string().min(1),
	stage: InterviewStageSchema,
	questionIndex: z.number().int().min(0),
});
export type InterviewTurn = z.infer<typeof InterviewTurnSchema>;

export const QuestionFeedbackSchema = z.object({
	questionIndex: z.number().int().min(0),
	question: z.string().min(1),
	score: z.number().min(1).max(5),
	strengths: z.array(z.string()).default([]),
	gaps: z.array(z.string()).default([]),
	suggestedFraming: z.string().default(''),
});
export type QuestionFeedback = z.infer<typeof QuestionFeedbackSchema>;

export const RubricScoreSchema = z.object({
	dimensionId: z.string().min(1),
	dimensionName: z.string().min(1),
	score: z.number().min(1).max(5),
	summary: z.string().min(1),
});
export type RubricScore = z.infer<typeof RubricScoreSchema>;

export const SessionScorecardSchema = z.object({
	overallScore: z.number().min(0).max(100),
	summary: z.string().min(1),
	topStrengths: z.array(z.string()).default([]),
	topImprovements: z.array(z.string()).default([]),
	rubricScores: z.array(RubricScoreSchema).default([]),
	completedAt: z.string().min(1),
});
export type SessionScorecard = z.infer<typeof SessionScorecardSchema>;

export const InterviewSessionSchema = z.object({
	id: z.string().min(1),
	templateId: z.string().min(1),
	templateName: z.string().min(1),
	role: z.string().min(1),
	seniority: SenioritySchema,
	targetQuestions: z.number().int().min(1).max(15),
	currentQuestionIndex: z.number().int().min(0),
	currentStage: InterviewStageSchema,
	status: SessionStatusSchema,
	jobDescription: z.string().optional(),
	resumeContext: z.string().optional(),
	turns: z.array(InterviewTurnSchema).default([]),
	questionFeedback: z.array(QuestionFeedbackSchema).default([]),
	scorecard: SessionScorecardSchema.optional(),
	createdAt: z.string().min(1),
	updatedAt: z.string().min(1),
});
export type InterviewSession = z.infer<typeof InterviewSessionSchema>;

export const SavedDocumentKindSchema = z.enum(['cv', 'jd']);
export type SavedDocumentKind = z.infer<typeof SavedDocumentKindSchema>;

export const SavedDocumentSchema = z.object({
	id: z.string().min(1),
	kind: SavedDocumentKindSchema,
	title: z.string().min(1),
	content: z.string().min(1),
	createdAt: z.string().min(1),
	updatedAt: z.string().min(1),
});
export type SavedDocument = z.infer<typeof SavedDocumentSchema>;
