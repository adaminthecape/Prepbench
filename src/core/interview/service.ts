import type { ChatMessage } from '../llm/openai.js';
import {
	DEFAULT_MAX_PASTE_TOKENS,
	estimateTokenCount,
	preprocessLongText,
	summarizeLongText,
	type SummarizeTextOptions,
} from '../llm/text-trim.js';
import type { ChatOptions, ChatResult } from '../service/app-service.js';
import type { ToolContext } from '../llm/tools/index.js';
import type { FileSystemInterface } from '../ports.js';
import { AppError } from '../utils/errors.js';
import { instanceIdFromDate, localTimestamp } from '../utils/time.js';
import type {
	InterviewSession,
	InterviewTemplate,
	InterviewTurn,
	SavedDocument,
	SavedDocumentKind,
	Seniority,
	SessionScorecard,
} from './schemas.js';
import { InterviewStore } from './storage.js';
import { INTERVIEW_TOOL_REGISTRY, type InterviewToolContext } from './tools.js';

export interface InterviewAppHost {
	getTrackedFs(): Promise<FileSystemInterface>;
	chat<C extends ToolContext = ToolContext>(
		history: readonly ChatMessage[],
		options?: ChatOptions<C>,
	): Promise<ChatResult>;
}

export interface StartInterviewOptions {
	templateId: string;
	role?: string;
	seniority?: Seniority;
	targetQuestions?: number;
	jobDescription?: string;
	skipJobDescriptionPreprocessing?: boolean;
	resumeContext?: string;
	skipResumePreprocessing?: boolean;
	onContentDelta?: (delta: string) => void;
}

const MAX_FOLLOW_UPS_PER_QUESTION = 2;
export const MAX_JOB_DESCRIPTION_TOKENS = DEFAULT_MAX_PASTE_TOKENS;
export const MAX_RESUME_TOKENS = DEFAULT_MAX_PASTE_TOKENS;
export { estimateTokenCount };

const JD_SUMMARY_OPTIONS: SummarizeTextOptions = {
	label: 'job description',
	maxTokens: MAX_JOB_DESCRIPTION_TOKENS,
	instructions:
		'Extract only the key responsibilities, required skills/qualifications, and notable domain context from the provided job description.',
};

const RESUME_SUMMARY_OPTIONS: SummarizeTextOptions = {
	label: 'resume / CV',
	maxTokens: MAX_RESUME_TOKENS,
	instructions:
		'Extract only the key roles, years of experience, core technical skills, and notable projects or achievements from the provided resume / CV.',
};

/**
 * Trims a job description via an LLM call when it exceeds `MAX_JOB_DESCRIPTION_TOKENS`,
 * extracting only the key responsibilities and requirements for use in interviewer prompts.
 */
export async function preprocessJobDescription(
	host: InterviewAppHost,
	jobDescription?: string,
): Promise<string | undefined> {
	return preprocessLongText(host, jobDescription, JD_SUMMARY_OPTIONS);
}

/**
 * Trims resume / CV notes via an LLM call when they exceed `MAX_RESUME_TOKENS`,
 * extracting only the key experience, skills, and projects for use in interviewer prompts.
 */
export async function preprocessResumeContext(
	host: InterviewAppHost,
	resumeContext?: string,
): Promise<string | undefined> {
	return preprocessLongText(host, resumeContext, RESUME_SUMMARY_OPTIONS);
}

function createTurnId(): string {
	return `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function countFollowUpsForQuestion(session: InterviewSession, questionIndex: number): number {
	return Math.max(
		0,
		session.turns.filter(
			(t) => t.role === 'interviewer' && t.questionIndex === questionIndex,
		).length - 1,
	);
}

function advancePastExhaustedQuestion(session: InterviewSession): boolean {
	const followUpsUsed = countFollowUpsForQuestion(session, session.currentQuestionIndex);
	if (
		followUpsUsed >= MAX_FOLLOW_UPS_PER_QUESTION &&
		session.currentQuestionIndex < session.targetQuestions - 1
	) {
		session.currentQuestionIndex += 1;
		session.currentStage =
			session.currentQuestionIndex >= session.targetQuestions - 1 ? 'wrap_up' : 'core';
		return true;
	}
	return false;
}

function withTransitionNudge(
	history: ChatMessage[],
	session: InterviewSession,
	template: InterviewTemplate,
	didAutoAdvance: boolean,
): ChatMessage[] {
	if (history.length === 0) return history;
	const followUpsUsed = countFollowUpsForQuestion(session, session.currentQuestionIndex);
	if (!didAutoAdvance && followUpsUsed === 0) {
		return history;
	}

	const last = history[history.length - 1];
	if (last.role !== 'user') return history;

	const suggestedTopic = template.starterQuestions[session.currentQuestionIndex];
	const cue = didAutoAdvance
		? [
				`[Interviewer cue: Move on to Question ${session.currentQuestionIndex + 1} of ${session.targetQuestions} on a NEW topic.`,
				suggestedTopic ? `Suggested question/topic: "${suggestedTopic}".` : '',
				`Do NOT repeat or rephrase your previous question.]`,
			]
				.filter(Boolean)
				.join(' ')
		: `[Interviewer cue: Do NOT repeat your previous question. Either advance to the next topic or ask a different angle.]`;

	return [
		...history.slice(0, -1),
		{ ...last, content: `${last.content}\n\n${cue}` },
	];
}

function createSessionId(): string {
	return `int_${instanceIdFromDate()}_${Math.random().toString(36).slice(2, 6)}`;
}

function createDocumentId(kind: SavedDocumentKind): string {
	return `${kind}_${instanceIdFromDate()}_${Math.random().toString(36).slice(2, 6)}`;
}

function fallbackDocumentTitle(kind: SavedDocumentKind, content: string): string {
	const firstLine = content
		.split(/\r?\n/)
		.map((line) => line.replace(/^[-*#\s]+/, '').trim())
		.find(Boolean);
	if (firstLine) {
		return firstLine.length > 56 ? `${firstLine.slice(0, 53).trimEnd()}...` : firstLine;
	}
	return kind === 'cv' ? 'Saved CV' : 'Saved Job Description';
}

async function generateDocumentTitle(
	host: InterviewAppHost,
	kind: SavedDocumentKind,
	content: string,
): Promise<string> {
	const label = kind === 'cv' ? 'resume / CV' : 'job description';
	try {
		const result = await host.chat(
			[
				{
					role: 'user',
					content: `Generate a concise 3 to 6 word title for this ${label}:\n\n${content.slice(0, 1200)}`,
				},
			],
			{
				systemPrompt:
					'You generate short, descriptive titles (3 to 6 words). Return only the title text with no quotes, prefix, or trailing punctuation.',
			},
		);
		const cleaned = result.reply
			.trim()
			.replace(/^["'`]+|["'`]+$/g, '')
			.split(/\r?\n/)[0]
			?.trim();
		if (cleaned) {
			return cleaned.length > 80 ? cleaned.slice(0, 80).trimEnd() : cleaned;
		}
	} catch {
		// Fall back to deterministic title when no model is configured or request fails.
	}
	return fallbackDocumentTitle(kind, content);
}

function toChatHistory(turns: readonly InterviewTurn[]): ChatMessage[] {
	return turns
		.filter((t) => t.role === 'interviewer' || t.role === 'candidate')
		.map((t) => ({
			role: t.role === 'interviewer' ? 'assistant' : 'user',
			content: t.content,
		}));
}

export function buildInterviewerSystemPrompt(
	session: InterviewSession,
	template: InterviewTemplate,
	options: { allowTools?: boolean } = {},
): string {
	const allowTools = options.allowTools ?? true;
	const rubricText = template.rubric
		.map((r) => `- ${r.name} (id: "${r.id}", weight: ${r.weight}): ${r.description}`)
		.join('\n');

	const starterText =
		template.starterQuestions.length > 0
			? `\nStarter questions you may draw from or adapt:\n${template.starterQuestions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`
			: '';

	const jdText = session.jobDescription?.trim()
		? `\nTarget Job Description:\n${session.jobDescription.trim()}`
		: '';

	const resumeText = session.resumeContext?.trim()
		? `\nCandidate Background / Resume Notes:\n${session.resumeContext.trim()}`
		: '';

	const followUpsOnCurrentQuestion = countFollowUpsForQuestion(
		session,
		session.currentQuestionIndex,
	);
	const followUpLimitReached = followUpsOnCurrentQuestion >= MAX_FOLLOW_UPS_PER_QUESTION;

	return [
		`You are an experienced technical/hiring interviewer conducting a realistic mock interview.`,
		`Template: ${template.name} (${template.category})`,
		`Target Role: ${session.role} (${session.seniority} level)`,
		`Total Questions Planned: ${session.targetQuestions}`,
		`Current Question Index (0-based): ${session.currentQuestionIndex} (Question ${session.currentQuestionIndex + 1} of ${session.targetQuestions})`,
		`Current Stage: ${session.currentStage}`,
		`Follow-ups Used on Current Question: ${followUpsOnCurrentQuestion} of ${MAX_FOLLOW_UPS_PER_QUESTION} max`,
		'',
		`Interviewer Guidelines:`,
		template.systemInstructions,
		'',
		`Rubric Dimensions:`,
		rubricText,
		starterText,
		jdText,
		resumeText,
		...(allowTools
			? [
					'',
					`Tool Usage Rules:`,
					`- Ask ONE clear question at a time and keep your spoken/written turns concise (suitable for text-to-speech).`,
					`- Never repeat or rephrase a question you already asked in this conversation.`,
					`- After the candidate answers a main question adequately, call \`record_question_feedback\` for that questionIndex.`,
					followUpLimitReached
						? `- Follow-up limit reached (${MAX_FOLLOW_UPS_PER_QUESTION}/${MAX_FOLLOW_UPS_PER_QUESTION}) for Question ${session.currentQuestionIndex + 1}: do NOT ask another follow-up. Call \`record_question_feedback\` and immediately call \`advance_question\` to move to the next questionIndex (or \`complete_interview\` if this was the final question).`
						: followUpsOnCurrentQuestion > 0
							? `- You already asked ${followUpsOnCurrentQuestion} follow-up on Question ${session.currentQuestionIndex + 1}. Prefer calling \`advance_question\` to move to the next question; only ask one final follow-up if a critical detail is still missing, using a fresh question.`
							: `- Prefer moving on once the candidate addresses the core question. Only ask a brief \`follow_up\` if the answer is genuinely incomplete or unclear (never more than 1–2 follow-ups per question).`,
					`- Once the final question (${session.targetQuestions} of ${session.targetQuestions}) has been answered and evaluated, call \`complete_interview\` with rubricScores matching the rubric dimension IDs above, then deliver a warm closing remark.`,
				]
			: [
					'',
					`Response Rules:`,
					`- Ask ONE clear question at a time and keep your response concise (suitable for text-to-speech).`,
				]),
	]
		.filter(Boolean)
		.join('\n');
}

function buildFallbackScorecard(
	session: InterviewSession,
	template: InterviewTemplate,
	summaryReply: string,
	completedAt: string,
): SessionScorecard {
	const avgFive =
		session.questionFeedback.length > 0
			? session.questionFeedback.reduce((sum, f) => sum + f.score, 0) /
				session.questionFeedback.length
			: 3.5;
	const overallScore = Math.round((avgFive / 5) * 100);
	const strengths = session.questionFeedback.flatMap((f) => f.strengths).slice(0, 3);
	const gaps = session.questionFeedback.flatMap((f) => f.gaps).slice(0, 3);

	return {
		overallScore,
		summary:
			summaryReply.trim() ||
			`Completed ${session.turns.filter((t) => t.role === 'candidate').length} responses for ${session.role}.`,
		topStrengths: strengths.length > 0 ? strengths : ['Completed the mock interview session.'],
		topImprovements:
			gaps.length > 0 ? gaps : ['Add concrete metrics and specific examples to answers.'],
		rubricScores: template.rubric.map((r) => ({
			dimensionId: r.id,
			dimensionName: r.name,
			score: Number(avgFive.toFixed(1)),
			summary: r.description,
		})),
		completedAt,
	};
}

export class InterviewService {
	constructor(private readonly host: InterviewAppHost) {}

	private async getStore(): Promise<{ store: InterviewStore; fs: FileSystemInterface }> {
		const fs = await this.host.getTrackedFs();
		return { store: new InterviewStore(fs), fs };
	}

	async listTemplates(): Promise<InterviewTemplate[]> {
		const { store } = await this.getStore();
		return store.listTemplates();
	}

	async getTemplate(id: string): Promise<InterviewTemplate | null> {
		const { store } = await this.getStore();
		return store.getTemplate(id);
	}

	async saveCustomTemplate(template: InterviewTemplate): Promise<InterviewTemplate> {
		const { store } = await this.getStore();
		return store.saveCustomTemplate(template);
	}

	async deleteCustomTemplate(id: string): Promise<void> {
		const { store } = await this.getStore();
		return store.deleteCustomTemplate(id);
	}

	async listSessions(): Promise<InterviewSession[]> {
		const { store } = await this.getStore();
		return store.listSessions();
	}

	async getSession(id: string): Promise<InterviewSession | null> {
		const { store } = await this.getStore();
		return store.getSession(id);
	}

	async deleteSession(id: string): Promise<void> {
		const { store } = await this.getStore();
		return store.deleteSession(id);
	}

	async listDocuments(kind?: SavedDocumentKind): Promise<SavedDocument[]> {
		const { store } = await this.getStore();
		return store.listDocuments(kind);
	}

	async saveDocument(options: {
		id?: string;
		kind: SavedDocumentKind;
		title?: string;
		content: string;
	}): Promise<SavedDocument> {
		const trimmedContent = options.content.trim();
		if (!trimmedContent) {
			throw new AppError('Document content cannot be empty.', 'invalid');
		}
		const { store } = await this.getStore();
		const now = localTimestamp();
		const existing = options.id
			? await store.getDocument(options.kind, options.id)
			: null;
		const title =
			options.title?.trim() ||
			(await generateDocumentTitle(this.host, options.kind, trimmedContent));

		return store.saveDocument({
			id: existing?.id ?? options.id ?? createDocumentId(options.kind),
			kind: options.kind,
			title,
			content: trimmedContent,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		});
	}

	async deleteDocument(kind: SavedDocumentKind, id: string): Promise<void> {
		const { store } = await this.getStore();
		return store.deleteDocument(kind, id);
	}

	async suggestDocumentTitle(kind: SavedDocumentKind, content: string): Promise<string> {
		const trimmed = content.trim();
		if (!trimmed) {
			throw new AppError('Document content cannot be empty.', 'invalid');
		}
		return generateDocumentTitle(this.host, kind, trimmed);
	}

	async summarizeJobDescription(
		jobDescription: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<string> {
		return summarizeLongText(this.host, jobDescription, {
			...JD_SUMMARY_OPTIONS,
			onContentDelta: options?.onContentDelta,
		});
	}

	async summarizeResumeContext(
		resumeContext: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<string> {
		return summarizeLongText(this.host, resumeContext, {
			...RESUME_SUMMARY_OPTIONS,
			onContentDelta: options?.onContentDelta,
		});
	}

	async startSession(options: StartInterviewOptions): Promise<InterviewSession> {
		const { store, fs } = await this.getStore();
		const template = await store.getTemplate(options.templateId);
		if (!template) {
			throw new AppError(`Interview template "${options.templateId}" not found.`, 'not_found');
		}

		const jobDescription = options.skipJobDescriptionPreprocessing
			? options.jobDescription?.trim() || undefined
			: await preprocessJobDescription(this.host, options.jobDescription);
		const resumeContext = options.skipResumePreprocessing
			? options.resumeContext?.trim() || undefined
			: await preprocessResumeContext(this.host, options.resumeContext);

		const now = localTimestamp();
		const session: InterviewSession = {
			id: createSessionId(),
			templateId: template.id,
			templateName: template.name,
			role: options.role?.trim() || template.role,
			seniority: options.seniority ?? template.seniority,
			targetQuestions: options.targetQuestions ?? template.questionCount,
			currentQuestionIndex: 0,
			currentStage: 'intro',
			status: 'in_progress',
			jobDescription,
			resumeContext,
			turns: [],
			questionFeedback: [],
			createdAt: now,
			updatedAt: now,
		};

		const systemPrompt = buildInterviewerSystemPrompt(session, template, { allowTools: false });
		const result = await this.host.chat(
			[
				{
					role: 'user',
					content:
						'Please greet me briefly as the interviewer and ask the first question.',
				},
			],
			{
				systemPrompt,
				onContentDelta: options.onContentDelta,
			},
		);

		const openingTurn: InterviewTurn = {
			id: createTurnId(),
			role: 'interviewer',
			content: result.reply.trim(),
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		};
		session.turns.push(openingTurn);
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}

	async submitAnswer(
		sessionId: string,
		answerText: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<InterviewSession> {
		const trimmed = answerText.trim();
		if (!trimmed) {
			throw new AppError('Answer cannot be empty.', 'invalid');
		}

		const { store, fs } = await this.getStore();
		const session = await store.getSession(sessionId);
		if (!session) {
			throw new AppError(`Interview session "${sessionId}" not found.`, 'not_found');
		}
		if (session.status === 'completed') {
			throw new AppError('This interview session is already completed.', 'conflict');
		}

		const template = await store.getTemplate(session.templateId);
		if (!template) {
			throw new AppError(`Template "${session.templateId}" not found.`, 'not_found');
		}

		session.turns.push({
			id: createTurnId(),
			role: 'candidate',
			content: trimmed,
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		});
		session.updatedAt = localTimestamp();
		await store.saveSession(session);

		const didAutoAdvance = advancePastExhaustedQuestion(session);
		const history = withTransitionNudge(
			toChatHistory(session.turns),
			session,
			template,
			didAutoAdvance,
		);

		const result = await this.host.chat<InterviewToolContext>(history, {
			systemPrompt: buildInterviewerSystemPrompt(session, template),
			tools: INTERVIEW_TOOL_REGISTRY,
			toolContext: { fs, session, now: localTimestamp },
			onContentDelta: options?.onContentDelta,
		});

		session.turns.push({
			id: createTurnId(),
			role: 'interviewer',
			content: result.reply.trim(),
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		});
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}

	async retryLastTurn(
		sessionId: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<InterviewSession> {
		const { store, fs } = await this.getStore();
		const session = await store.getSession(sessionId);
		if (!session) {
			throw new AppError(`Interview session "${sessionId}" not found.`, 'not_found');
		}
		if (session.status === 'completed') {
			throw new AppError('This interview session is already completed.', 'conflict');
		}

		const template = await store.getTemplate(session.templateId);
		if (!template) {
			throw new AppError(`Template "${session.templateId}" not found.`, 'not_found');
		}

		let lastCandidateIdx = -1;
		for (let i = session.turns.length - 1; i >= 0; i--) {
			if (session.turns[i].role === 'candidate') {
				lastCandidateIdx = i;
				break;
			}
		}
		if (lastCandidateIdx === -1) {
			throw new AppError('No candidate message to retry yet.', 'invalid');
		}

		session.turns = session.turns.slice(0, lastCandidateIdx + 1);
		session.updatedAt = localTimestamp();
		await store.saveSession(session);

		const didAutoAdvance = advancePastExhaustedQuestion(session);
		const history = withTransitionNudge(
			toChatHistory(session.turns),
			session,
			template,
			didAutoAdvance,
		);

		const result = await this.host.chat<InterviewToolContext>(history, {
			systemPrompt: buildInterviewerSystemPrompt(session, template),
			tools: INTERVIEW_TOOL_REGISTRY,
			toolContext: { fs, session, now: localTimestamp },
			onContentDelta: options?.onContentDelta,
		});

		session.turns.push({
			id: createTurnId(),
			role: 'interviewer',
			content: result.reply.trim(),
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		});
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}

	async skipQuestion(
		sessionId: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<InterviewSession> {
		const { store, fs } = await this.getStore();
		const session = await store.getSession(sessionId);
		if (!session) {
			throw new AppError(`Interview session "${sessionId}" not found.`, 'not_found');
		}
		if (session.status === 'completed') {
			throw new AppError('This interview session is already completed.', 'conflict');
		}
		if (session.currentQuestionIndex >= session.targetQuestions - 1) {
			throw new AppError('Already on the final question.', 'invalid');
		}

		const template = await store.getTemplate(session.templateId);
		if (!template) {
			throw new AppError(`Template "${session.templateId}" not found.`, 'not_found');
		}

		session.currentQuestionIndex += 1;
		session.currentStage =
			session.currentQuestionIndex >= session.targetQuestions - 1 ? 'wrap_up' : 'core';
		session.updatedAt = localTimestamp();
		await store.saveSession(session);

		const history: ChatMessage[] = [
			...toChatHistory(session.turns),
			{
				role: 'user',
				content: `Please skip the previous question and ask Question ${session.currentQuestionIndex + 1} of ${session.targetQuestions} now.`,
			},
		];

		const result = await this.host.chat(history, {
			systemPrompt: buildInterviewerSystemPrompt(session, template, { allowTools: false }),
			onContentDelta: options?.onContentDelta,
		});

		session.turns.push({
			id: createTurnId(),
			role: 'interviewer',
			content: result.reply.trim(),
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		});
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}

	async requestHint(
		sessionId: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<InterviewSession> {
		const { store } = await this.getStore();
		const session = await store.getSession(sessionId);
		if (!session) {
			throw new AppError(`Interview session "${sessionId}" not found.`, 'not_found');
		}
		const template = await store.getTemplate(session.templateId);
		if (!template) {
			throw new AppError(`Template "${session.templateId}" not found.`, 'not_found');
		}

		const lastInterviewerTurn = [...session.turns]
			.reverse()
			.find((t) => t.role === 'interviewer');

		const systemPrompt = [
			`You are a helpful career coach speaking directly to the job candidate (using "you").`,
			`The user is the candidate being interviewed for a ${session.role} (${session.seniority} level) ${template.name} interview.`,
			'Give them 2 short sentences of advice on how to answer the question they were just asked, without writing the full answer or referring to "the candidate" in the third person.',
		].join(' ');

		const userPrompt = lastInterviewerTurn
			? `The interviewer just asked me:\n"${lastInterviewerTurn.content.trim()}"\n\nI am the candidate and I am stuck on how to answer. Give me a short 2-sentence hint (addressing me as "you") on what structure or angle to use in my answer, without giving away the full answer.`
			: 'I am the candidate and I am stuck on the current question. Give me a short 2-sentence hint (addressing me as "you") on what structure or angle to use in my answer, without giving away the full answer.';

		const result = await this.host.chat([{ role: 'user', content: userPrompt }], {
			systemPrompt,
			onContentDelta: options?.onContentDelta,
		});

		session.turns.push({
			id: createTurnId(),
			role: 'hint',
			content: result.reply.trim(),
			timestamp: localTimestamp(),
			stage: session.currentStage,
			questionIndex: session.currentQuestionIndex,
		});
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}

	async finishSession(
		sessionId: string,
		options?: { onContentDelta?: (delta: string) => void },
	): Promise<InterviewSession> {
		const { store, fs } = await this.getStore();
		const session = await store.getSession(sessionId);
		if (!session) {
			throw new AppError(`Interview session "${sessionId}" not found.`, 'not_found');
		}
		if (session.status === 'completed' && session.scorecard) {
			return session;
		}
		const template = await store.getTemplate(session.templateId);
		if (!template) {
			throw new AppError(`Template "${session.templateId}" not found.`, 'not_found');
		}

		const history: ChatMessage[] = [
			...toChatHistory(session.turns),
			{
				role: 'user',
				content:
					'Let us wrap up the interview now. Please evaluate any ungraded answers with record_question_feedback and call complete_interview with my final scorecard.',
			},
		];

		const result = await this.host.chat<InterviewToolContext>(history, {
			systemPrompt: buildInterviewerSystemPrompt(session, template),
			tools: INTERVIEW_TOOL_REGISTRY,
			toolContext: { fs, session, now: localTimestamp },
			onContentDelta: options?.onContentDelta,
		});

		if (!session.scorecard) {
			session.scorecard = buildFallbackScorecard(
				session,
				template,
				result.reply,
				localTimestamp(),
			);
			session.status = 'completed';
			session.currentStage = 'wrap_up';
		}

		if (result.reply.trim()) {
			session.turns.push({
				id: createTurnId(),
				role: 'interviewer',
				content: result.reply.trim(),
				timestamp: localTimestamp(),
				stage: 'wrap_up',
				questionIndex: session.currentQuestionIndex,
			});
		}
		session.updatedAt = localTimestamp();

		return store.saveSession(session);
	}
}
