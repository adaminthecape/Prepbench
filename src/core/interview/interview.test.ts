import { describe, expect, it } from 'vitest';
import type { DirEntry, FileSystemInterface } from '../ports.js';
import type { ChatMessage } from '../llm/openai.js';
import type { ChatOptions, ChatResult } from '../service/app-service.js';
import type { ToolContext } from '../llm/tools/index.js';
import {
	BUILTIN_INTERVIEW_TEMPLATES,
	estimateTokenCount,
	formatSessionMarkdown,
	InterviewService,
	InterviewStore,
	MAX_JOB_DESCRIPTION_TOKENS,
	type InterviewAppHost,
	type InterviewToolContext,
} from './index.js';

function createMemoryFs(): FileSystemInterface {
	const files = new Map<string, string>();
	const dirs = new Set<string>();

	const normalize = (k: string) => k.replace(/^\/+|\/+$/g, '');

	return {
		async readText(key) {
			const val = files.get(normalize(key));
			if (val === undefined) throw new Error(`Missing file: ${key}`);
			return val;
		},
		async readTextIfExists(key) {
			return files.get(normalize(key)) ?? null;
		},
		async writeText(key, content) {
			files.set(normalize(key), content);
		},
		async createTextIfMissing(key, content) {
			const norm = normalize(key);
			if (files.has(norm)) return false;
			files.set(norm, content);
			return true;
		},
		async appendText(key, content) {
			const norm = normalize(key);
			files.set(norm, (files.get(norm) ?? '') + content);
		},
		async listDirectory(key) {
			const prefix = normalize(key);
			const entries: DirEntry[] = [];
			const seen = new Set<string>();
			for (const fileKey of files.keys()) {
				const rel = prefix ? (fileKey.startsWith(`${prefix}/`) ? fileKey.slice(prefix.length + 1) : null) : fileKey;
				if (!rel) continue;
				const slash = rel.indexOf('/');
				const name = slash === -1 ? rel : rel.slice(0, slash);
				if (seen.has(name)) continue;
				seen.add(name);
				entries.push({ name, isFile: slash === -1, isDirectory: slash !== -1 });
			}
			return entries;
		},
		async ensureDirectory(key) {
			dirs.add(normalize(key));
		},
		async createDirectoryIfMissing(key) {
			const norm = normalize(key);
			if (dirs.has(norm)) return false;
			dirs.add(norm);
			return true;
		},
		async fileExists(key) {
			return files.has(normalize(key));
		},
		async moveFile(fromKey, toKey) {
			const from = normalize(fromKey);
			const to = normalize(toKey);
			const val = files.get(from);
			if (val === undefined) throw new Error(`Missing file: ${fromKey}`);
			files.set(to, val);
			files.delete(from);
		},
		async removePath(key) {
			const norm = normalize(key);
			files.delete(norm);
			for (const f of [...files.keys()]) {
				if (f.startsWith(`${norm}/`)) files.delete(f);
			}
		},
	};
}

describe('InterviewStore', () => {
	it('lists built-in templates and protects them from overwrite/delete', async () => {
		const fs = createMemoryFs();
		const store = new InterviewStore(fs);

		const templates = await store.listTemplates();
		expect(templates.length).toBe(BUILTIN_INTERVIEW_TEMPLATES.length);

		await expect(
			store.saveCustomTemplate({ ...BUILTIN_INTERVIEW_TEMPLATES[0], builtIn: false }),
		).rejects.toThrow(/Cannot overwrite built-in/);

		await expect(store.deleteCustomTemplate('behavioral-star')).rejects.toThrow(
			/Cannot delete built-in/,
		);
	});

	it('saves and retrieves custom templates', async () => {
		const fs = createMemoryFs();
		const store = new InterviewStore(fs);

		await store.saveCustomTemplate({
			id: 'staff-rust',
			name: 'Staff Rust Systems',
			category: 'Technical',
			description: 'Async runtime and memory safety deep dive.',
			role: 'Staff Systems Engineer',
			seniority: 'staff',
			questionCount: 4,
			durationMinutes: 30,
			systemInstructions: 'Focus on ownership, lifetimes, and async cancellation.',
			rubric: [{ id: 'safety', name: 'Memory Safety', description: 'Soundness', weight: 1 }],
			starterQuestions: ['Explain Pin and Unpin.'],
			builtIn: false,
		});

		const loaded = await store.getTemplate('staff-rust');
		expect(loaded?.name).toBe('Staff Rust Systems');
		expect(loaded?.builtIn).toBe(false);
	});
});

describe('InterviewService', () => {
	it('runs start -> submitAnswer (with tool calls) -> finishSession -> markdown export', async () => {
		const fs = createMemoryFs();
		let step = 0;

		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat<C extends ToolContext = ToolContext>(
				_history: readonly ChatMessage[],
				options?: ChatOptions<C>,
			): Promise<ChatResult> {
				step += 1;
				const ctx = options?.toolContext;
				const tools = options?.tools;

				if (step === 1) {
					return {
						reply: 'Welcome! Tell me about a disagreement with a teammate and how you resolved it.',
						toolEvents: [],
						toolErrors: 0,
					};
				}

				if (step === 2 && tools && ctx) {
					await tools.record_question_feedback.invoke(
						{
							questionIndex: 0,
							question: 'Tell me about a disagreement with a teammate.',
							score: 4,
							strengths: ['Clear STAR structure', 'Empathy'],
							gaps: ['Could quantify impact'],
							suggestedFraming: 'Mention the latency reduction metric at the end.',
						},
						ctx,
					);
					await tools.advance_question.invoke(
						{ nextQuestionIndex: 1, nextStage: 'core' },
						ctx,
					);
					return {
						reply: 'Great example. Next question: tell me about a time requirements were ambiguous.',
						toolEvents: [],
						toolErrors: 0,
					};
				}

				if (step === 3 && tools && ctx) {
					await tools.complete_interview.invoke(
						{
							overallScore: 84,
							summary: 'Strong behavioral storytelling with clear ownership.',
							topStrengths: ['Structured STAR responses'],
							topImprovements: ['Quantify outcomes with metrics'],
							rubricScores: [
								{
									dimensionId: 'star_structure',
									dimensionName: 'STAR Structure',
									score: 4,
									summary: 'Consistent Situation/Action/Result framing.',
								},
							],
						},
						ctx,
					);
					return {
						reply: 'Thanks for practicing today! Here is your scorecard.',
						toolEvents: [],
						toolErrors: 0,
					};
				}

				return { reply: 'Fallback', toolEvents: [], toolErrors: 0 };
			},
		};

		const service = new InterviewService(host);
		const started = await service.startSession({
			templateId: 'behavioral-star',
			role: 'Senior Frontend Engineer',
			seniority: 'senior',
			targetQuestions: 3,
		});

		expect(started.status).toBe('in_progress');
		expect(started.turns).toHaveLength(1);

		const afterAnswer = await service.submitAnswer(
			started.id,
			'We disagreed on state management, so I wrote a small benchmark and aligned the team.',
		);
		expect(afterAnswer.currentQuestionIndex).toBe(1);
		expect(afterAnswer.currentStage).toBe('core');
		expect(afterAnswer.questionFeedback).toHaveLength(1);
		expect(afterAnswer.turns).toHaveLength(3);

		const completed = await service.finishSession(started.id);
		expect(completed.status).toBe('completed');
		expect(completed.scorecard?.overallScore).toBe(84);

		const md = formatSessionMarkdown(completed);
		expect(md).toContain('Overall Score: 84/100');
		expect(md).toContain('STAR Structure');
	});

	it('generates a fallback scorecard if model omits complete_interview tool call', async () => {
		const fs = createMemoryFs();
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat() {
				return { reply: 'Good job overall!', toolEvents: [], toolErrors: 0 };
			},
		};
		const service = new InterviewService(host);
		const session = await service.startSession({ templateId: 'recruiter-screen' });
		const finished = await service.finishSession(session.id);

		expect(finished.status).toBe('completed');
		expect(finished.scorecard).toBeDefined();
		expect(finished.scorecard?.rubricScores.length).toBeGreaterThan(0);
	});

	it('retries the latest candidate turn and replaces the previous assistant reply', async () => {
		const fs = createMemoryFs();
		let calls = 0;
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat() {
				calls += 1;
				return { reply: `Response #${calls}`, toolEvents: [], toolErrors: 0 };
			},
		};
		const service = new InterviewService(host);
		const session = await service.startSession({ templateId: 'behavioral-star' });
		const afterAnswer = await service.submitAnswer(session.id, 'My first answer.');
		expect(afterAnswer.turns[afterAnswer.turns.length - 1].content).toBe('Response #2');

		const afterRetry = await service.retryLastTurn(session.id);
		expect(afterRetry.turns).toHaveLength(3);
		expect(afterRetry.turns[2].content).toBe('Response #3');
	});

	it('skips to the next question without exposing tools to the model', async () => {
		const fs = createMemoryFs();
		let calls = 0;
		const seenToolCounts: number[] = [];
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(_history, options) {
				calls += 1;
				seenToolCounts.push(Object.keys(options?.tools ?? {}).length);
				return { reply: `Question ${calls}`, toolEvents: [], toolErrors: 0 };
			},
		};
		const service = new InterviewService(host);
		const session = await service.startSession({
			templateId: 'behavioral-star',
			targetQuestions: 3,
		});
		expect(session.currentQuestionIndex).toBe(0);

		const skipped = await service.skipQuestion(session.id);
		expect(skipped.currentQuestionIndex).toBe(1);
		expect(skipped.currentStage).toBe('core');
		expect(skipped.turns).toHaveLength(2);
		expect(skipped.turns[1].content).toBe('Question 2');
		expect(seenToolCounts).toEqual([0, 0]);
	});

	it('anchors requestHint to the latest interviewer question with a coaching system prompt', async () => {
		const fs = createMemoryFs();
		let calls = 0;
		let hintHistory: ChatMessage[] = [];
		let hintSystemPrompt = '';
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(history, options) {
				calls += 1;
				if (calls === 1) {
					return { reply: 'Tell me about your teamwork style.', toolEvents: [], toolErrors: 0 };
				}
				if (calls === 2) {
					return {
						reply: 'What would you add regarding potential roles in the future?',
						toolEvents: [],
						toolErrors: 0,
					};
				}
				hintHistory = [...history];
				hintSystemPrompt = options?.systemPrompt ?? '';
				return { reply: 'Focus on growth goals.', toolEvents: [], toolErrors: 0 };
			},
		};
		const service = new InterviewService(host);
		const session = await service.startSession({ templateId: 'recruiter-screen' });
		await service.submitAnswer(session.id, 'I enjoy working with teams.');

		const updated = await service.requestHint(session.id);

		const hintTurn = updated.turns[updated.turns.length - 1];
		expect(hintTurn.role).toBe('hint');
		expect(hintTurn.content).toBe('Focus on growth goals.');
		expect(hintSystemPrompt).toContain('career coach speaking directly to the job candidate');
		expect(hintSystemPrompt).not.toContain('Ask ONE clear question');
		expect(hintHistory).toHaveLength(1);
		expect(hintHistory[0].content).toContain(
			'What would you add regarding potential roles in the future?',
		);
		expect(hintHistory[0].content).toContain('I am the candidate');
		expect(hintHistory[0].content).not.toContain('I enjoy working with teams.');

		// Subsequent turns should omit the hint turn from LLM chat history.
		let nextHistory: ChatMessage[] = [];
		const host2: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(history) {
				nextHistory = [...history];
				return { reply: 'Next question.', toolEvents: [], toolErrors: 0 };
			},
		};
		await new InterviewService(host2).submitAnswer(session.id, 'My next answer.');
		expect(nextHistory.some((m) => m.content.includes('Focus on growth goals.'))).toBe(false);
	});

	it('caps follow-up questions at 2 per question even if model never calls advance_question', async () => {
		const fs = createMemoryFs();
		const prompts: string[] = [];
		const histories: ChatMessage[][] = [];
		let turn = 0;
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(history, options) {
				turn += 1;
				histories.push([...history]);
				if (options?.systemPrompt) {
					prompts.push(options.systemPrompt);
				}
				return { reply: `Turn ${turn}`, toolEvents: [], toolErrors: 0 };
			},
		};
		const service = new InterviewService(host);
		const session = await service.startSession({
			templateId: 'behavioral-star',
			targetQuestions: 3,
		});

		await service.submitAnswer(session.id, 'Answer 1');
		await service.submitAnswer(session.id, 'Follow-up answer 1');
		const afterThird = await service.submitAnswer(session.id, 'Follow-up answer 2');

		expect(prompts[1]).toContain('Follow-ups Used on Current Question: 0 of 2 max');
		expect(prompts[2]).toContain('Follow-ups Used on Current Question: 1 of 2 max');
		// On the 3rd submission (after 2 follow-ups on Q1), service auto-advances to Q2 and nudges onto a new topic.
		expect(prompts[3]).toContain('Question 2 of 3');
		const lastUserMsg = histories[3][histories[3].length - 1];
		expect(lastUserMsg.content).toContain('Move on to Question 2 of 3 on a NEW topic');
		expect(lastUserMsg.content).toContain('Do NOT repeat or rephrase your previous question');
		expect(afterThird.currentQuestionIndex).toBe(1);
		expect(afterThird.currentStage).toBe('core');
	});

	it('keeps job descriptions at or under 250 tokens without an LLM extraction call', async () => {
		const fs = createMemoryFs();
		const chatCalls: string[] = [];
		const shortJd = 'Build TypeScript APIs and Vue 3 interfaces for local-first apps.';
		expect(estimateTokenCount(shortJd)).toBeLessThanOrEqual(MAX_JOB_DESCRIPTION_TOKENS);

		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(history, options) {
				chatCalls.push(options?.systemPrompt ?? '');
				expect(history[0]?.content).toContain('greet me briefly');
				return { reply: 'Hello! Tell me about your TypeScript experience.', toolEvents: [], toolErrors: 0 };
			},
		};

		const service = new InterviewService(host);
		const session = await service.startSession({
			templateId: 'custom-jd',
			jobDescription: `  ${shortJd}  `,
		});

		expect(chatCalls).toHaveLength(1);
		expect(session.jobDescription).toBe(shortJd);
		expect(chatCalls[0]).toContain(shortJd);
	});

	it('trims job descriptions over 250 tokens via an LLM call before starting the session', async () => {
		const fs = createMemoryFs();
		const calls: Array<{
			history: readonly ChatMessage[];
			systemPrompt?: string;
			hasDeltaCallback: boolean;
		}> = [];
		const streamedDeltas: string[] = [];
		const largeJd = 'We are seeking a Senior Platform Engineer to own distributed storage, observability, and API reliability. '.repeat(
			15,
		);
		expect(estimateTokenCount(largeJd)).toBeGreaterThan(MAX_JOB_DESCRIPTION_TOKENS);

		const extractedSummary =
			'- Own distributed storage and API reliability\n- Build observability and incident response tooling';

		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(history, options) {
				calls.push({
					history,
					systemPrompt: options?.systemPrompt,
					hasDeltaCallback: Boolean(options?.onContentDelta),
				});
				if (calls.length === 1) {
					return { reply: extractedSummary, toolEvents: [], toolErrors: 0 };
				}
				options?.onContentDelta?.('Welcome! ');
				return { reply: 'Welcome! Tell me about distributed storage.', toolEvents: [], toolErrors: 0 };
			},
		};

		const service = new InterviewService(host);
		const session = await service.startSession({
			templateId: 'custom-jd',
			jobDescription: largeJd,
			onContentDelta: (delta) => streamedDeltas.push(delta),
		});

		expect(calls).toHaveLength(2);
		expect(calls[0].hasDeltaCallback).toBe(false);
		expect(calls[0].history[0]?.content).toContain(largeJd.trim());
		expect(calls[1].hasDeltaCallback).toBe(true);
		expect(calls[1].systemPrompt).toContain(extractedSummary);
		expect(calls[1].systemPrompt).not.toContain('We are seeking a Senior Platform Engineer');
		expect(session.jobDescription).toBe(extractedSummary);
		expect(streamedDeltas).toEqual(['Welcome! ']);
	});

	it('falls back to the original job description if LLM extraction fails', async () => {
		const fs = createMemoryFs();
		const largeJd = 'Required: Kubernetes, Go, PostgreSQL, and multi-region failover design. '.repeat(25);
		expect(estimateTokenCount(largeJd)).toBeGreaterThan(MAX_JOB_DESCRIPTION_TOKENS);

		let callCount = 0;
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat() {
				callCount += 1;
				if (callCount === 1) {
					throw new Error('Transient extraction failure');
				}
				return { reply: 'Hello! Let us begin.', toolEvents: [], toolErrors: 0 };
			},
		};

		const service = new InterviewService(host);
		const session = await service.startSession({
			templateId: 'custom-jd',
			jobDescription: largeJd,
		});

		expect(callCount).toBe(2);
		expect(session.jobDescription).toBe(largeJd.trim());
	});

	it('streams summary via summarizeJobDescription and respects skipJobDescriptionPreprocessing', async () => {
		const fs = createMemoryFs();
		const largeJd = 'Own distributed storage, telemetry, and multi-region failover. '.repeat(25);
		const deltas: string[] = [];
		const prompts: string[] = [];
		let callCount = 0;

		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat(_history, options) {
				callCount += 1;
				if (options?.systemPrompt) {
					prompts.push(options.systemPrompt);
				}
				if (callCount === 1) {
					options?.onContentDelta?.('- Own storage');
					options?.onContentDelta?.('\n- Own failover');
					return { reply: '- Own storage\n- Own failover', toolEvents: [], toolErrors: 0 };
				}
				return { reply: 'Hello! Let us start.', toolEvents: [], toolErrors: 0 };
			},
		};

		const service = new InterviewService(host);
		const summary = await service.summarizeJobDescription(largeJd, {
			onContentDelta: (d) => deltas.push(d),
		});
		expect(summary).toBe('- Own storage\n- Own failover');
		expect(deltas).toEqual(['- Own storage', '\n- Own failover']);

		const session = await service.startSession({
			templateId: 'custom-jd',
			jobDescription: largeJd,
			skipJobDescriptionPreprocessing: true,
		});
		expect(callCount).toBe(2);
		expect(session.jobDescription).toBe(largeJd.trim());
		expect(prompts[1]).toContain(largeJd.trim());
	});

	it('saves, lists, updates, auto-titles, and deletes CVs and JDs in the library', async () => {
		const fs = createMemoryFs();
		let titleCalls = 0;
		const host: InterviewAppHost = {
			async getTrackedFs() {
				return fs;
			},
			async chat() {
				titleCalls += 1;
				if (titleCalls === 1) {
					return { reply: '"Staff Rust Systems Engineer"', toolEvents: [], toolErrors: 0 };
				}
				throw new Error('Offline / no model');
			},
		};

		const service = new InterviewService(host);

		// 1. Save JD with blank title -> uses LLM-generated title (quotes stripped)
		const autoTitledJd = await service.saveDocument({
			kind: 'jd',
			content: 'Design distributed consensus and low-latency storage engines in Rust.',
		});
		expect(autoTitledJd.title).toBe('Staff Rust Systems Engineer');
		expect(titleCalls).toBe(1);

		// 2. Save CV with blank title when LLM fails -> falls back to first meaningful line
		const fallbackCv = await service.saveDocument({
			kind: 'cv',
			title: '   ',
			content: '# Jane Doe - Principal Engineer\n10 years building distributed databases.',
		});
		expect(fallbackCv.title).toBe('Jane Doe - Principal Engineer');

		// 3. Save CV with explicit title -> does not call LLM
		const explicitCv = await service.saveDocument({
			kind: 'cv',
			title: 'Frontend Resume',
			content: 'Vue 3, TypeScript, WebGPU.',
		});
		expect(explicitCv.title).toBe('Frontend Resume');
		expect(titleCalls).toBe(2);

		// 4. List by kind & all
		expect(await service.listDocuments('cv')).toHaveLength(2);
		expect(await service.listDocuments('jd')).toHaveLength(1);
		expect(await service.listDocuments()).toHaveLength(3);

		// 5. Update preserves createdAt
		const updated = await service.saveDocument({
			id: explicitCv.id,
			kind: 'cv',
			title: 'Frontend & Systems Resume',
			content: 'Vue 3, TypeScript, WebGPU, Rust.',
		});
		expect(updated.createdAt).toBe(explicitCv.createdAt);
		expect(updated.title).toBe('Frontend & Systems Resume');

		// 6. Delete
		await service.deleteDocument('jd', autoTitledJd.id);
		expect(await service.listDocuments('jd')).toHaveLength(0);

		// 7. Manual title suggestion
		const suggested = await service.suggestDocumentTitle(
			'cv',
			'Built distributed systems in Rust.',
		);
		expect(suggested).toBe('Built distributed systems in Rust.');
	});
});
