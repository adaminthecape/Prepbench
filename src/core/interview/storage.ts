import type { FileSystemInterface } from '../ports.js';
import { AppError, formatZodIssues } from '../utils/errors.js';
import { parseJson } from '../utils/json.js';
import {
	InterviewSessionSchema,
	InterviewTemplateSchema,
	SavedDocumentSchema,
	type InterviewSession,
	type InterviewTemplate,
	type SavedDocument,
	type SavedDocumentKind,
} from './schemas.js';
import { BUILTIN_INTERVIEW_TEMPLATES, getBuiltinTemplate } from './templates.js';

const SESSIONS_DIR = 'interview/sessions';
const TEMPLATES_DIR = 'interview/templates';
const DOCUMENTS_DIR = 'interview/documents';

function sanitizeId(id: string): string {
	const trimmed = id.trim();
	if (!trimmed || /[/\\]/.test(trimmed) || trimmed.includes('..')) {
		throw new AppError(`Invalid identifier "${id}".`, 'invalid');
	}
	return trimmed;
}

function sessionKey(id: string): string {
	return `${SESSIONS_DIR}/${sanitizeId(id)}.json`;
}

function templateKey(id: string): string {
	return `${TEMPLATES_DIR}/${sanitizeId(id)}.json`;
}

function documentDir(kind: SavedDocumentKind): string {
	return `${DOCUMENTS_DIR}/${kind}`;
}

function documentKey(kind: SavedDocumentKind, id: string): string {
	return `${documentDir(kind)}/${sanitizeId(id)}.json`;
}

export class InterviewStore {
	constructor(private readonly fs: FileSystemInterface) {}

	async listTemplates(): Promise<InterviewTemplate[]> {
		const custom = await this.listCustomTemplates();
		return [...BUILTIN_INTERVIEW_TEMPLATES, ...custom];
	}

	async listCustomTemplates(): Promise<InterviewTemplate[]> {
		const entries = await this.fs.listDirectory(TEMPLATES_DIR);
		const results: InterviewTemplate[] = [];
		for (const entry of entries) {
			if (!entry.isFile || !entry.name.endsWith('.json')) continue;
			const raw = await this.fs.readTextIfExists(`${TEMPLATES_DIR}/${entry.name}`);
			if (!raw) continue;
			const parsed = InterviewTemplateSchema.safeParse(
				parseJson(raw, `Template ${entry.name}`),
			);
			if (parsed.success) {
				results.push({ ...parsed.data, builtIn: false });
			}
		}
		return results.sort((a, b) => a.name.localeCompare(b.name));
	}

	async getTemplate(id: string): Promise<InterviewTemplate | null> {
		const builtin = getBuiltinTemplate(id);
		if (builtin) return builtin;
		const raw = await this.fs.readTextIfExists(templateKey(id));
		if (!raw) return null;
		const parsed = InterviewTemplateSchema.safeParse(parseJson(raw, `Template ${id}`));
		if (!parsed.success) {
			throw new AppError(`Invalid template "${id}": ${formatZodIssues(parsed.error)}`, 'failed');
		}
		return { ...parsed.data, builtIn: false };
	}

	async saveCustomTemplate(template: InterviewTemplate): Promise<InterviewTemplate> {
		if (getBuiltinTemplate(template.id)) {
			throw new AppError(
				`Cannot overwrite built-in template "${template.id}".`,
				'conflict',
			);
		}
		const normalized: InterviewTemplate = { ...template, builtIn: false };
		const parsed = InterviewTemplateSchema.safeParse(normalized);
		if (!parsed.success) {
			throw new AppError(`Invalid template: ${formatZodIssues(parsed.error)}`, 'invalid');
		}
		await this.fs.ensureDirectory(TEMPLATES_DIR);
		await this.fs.writeText(
			templateKey(parsed.data.id),
			JSON.stringify(parsed.data, null, 2),
		);
		return parsed.data;
	}

	async deleteCustomTemplate(id: string): Promise<void> {
		if (getBuiltinTemplate(id)) {
			throw new AppError(`Cannot delete built-in template "${id}".`, 'conflict');
		}
		await this.fs.removePath(templateKey(id));
	}

	async listSessions(): Promise<InterviewSession[]> {
		const entries = await this.fs.listDirectory(SESSIONS_DIR);
		const sessions: InterviewSession[] = [];
		for (const entry of entries) {
			if (!entry.isFile || !entry.name.endsWith('.json')) continue;
			const raw = await this.fs.readTextIfExists(`${SESSIONS_DIR}/${entry.name}`);
			if (!raw) continue;
			const parsed = InterviewSessionSchema.safeParse(
				parseJson(raw, `Interview session ${entry.name}`),
			);
			if (parsed.success) {
				sessions.push(parsed.data);
			}
		}
		return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	async getSession(id: string): Promise<InterviewSession | null> {
		const raw = await this.fs.readTextIfExists(sessionKey(id));
		if (!raw) return null;
		const parsed = InterviewSessionSchema.safeParse(
			parseJson(raw, `Interview session ${id}`),
		);
		if (!parsed.success) {
			throw new AppError(
				`Invalid interview session "${id}": ${formatZodIssues(parsed.error)}`,
				'failed',
			);
		}
		return parsed.data;
	}

	async saveSession(session: InterviewSession): Promise<InterviewSession> {
		const parsed = InterviewSessionSchema.safeParse(session);
		if (!parsed.success) {
			throw new AppError(
				`Invalid interview session: ${formatZodIssues(parsed.error)}`,
				'invalid',
			);
		}
		await this.fs.ensureDirectory(SESSIONS_DIR);
		await this.fs.writeText(
			sessionKey(parsed.data.id),
			JSON.stringify(parsed.data, null, 2),
		);
		return parsed.data;
	}

	async deleteSession(id: string): Promise<void> {
		await this.fs.removePath(sessionKey(id));
	}

	async listDocuments(kind?: SavedDocumentKind): Promise<SavedDocument[]> {
		const kinds: SavedDocumentKind[] = kind ? [kind] : ['cv', 'jd'];
		const results: SavedDocument[] = [];
		for (const k of kinds) {
			const dir = documentDir(k);
			const entries = await this.fs.listDirectory(dir);
			for (const entry of entries) {
				if (!entry.isFile || !entry.name.endsWith('.json')) continue;
				const raw = await this.fs.readTextIfExists(`${dir}/${entry.name}`);
				if (!raw) continue;
				const parsed = SavedDocumentSchema.safeParse(
					parseJson(raw, `Saved document ${entry.name}`),
				);
				if (parsed.success) {
					results.push(parsed.data);
				}
			}
		}
		return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	async getDocument(kind: SavedDocumentKind, id: string): Promise<SavedDocument | null> {
		const raw = await this.fs.readTextIfExists(documentKey(kind, id));
		if (!raw) return null;
		const parsed = SavedDocumentSchema.safeParse(
			parseJson(raw, `Saved document ${id}`),
		);
		if (!parsed.success) {
			throw new AppError(
				`Invalid saved document "${id}": ${formatZodIssues(parsed.error)}`,
				'failed',
			);
		}
		return parsed.data;
	}

	async saveDocument(doc: SavedDocument): Promise<SavedDocument> {
		const parsed = SavedDocumentSchema.safeParse(doc);
		if (!parsed.success) {
			throw new AppError(
				`Invalid saved document: ${formatZodIssues(parsed.error)}`,
				'invalid',
			);
		}
		const dir = documentDir(parsed.data.kind);
		await this.fs.ensureDirectory(dir);
		await this.fs.writeText(
			documentKey(parsed.data.kind, parsed.data.id),
			JSON.stringify(parsed.data, null, 2),
		);
		return parsed.data;
	}

	async deleteDocument(kind: SavedDocumentKind, id: string): Promise<void> {
		await this.fs.removePath(documentKey(kind, id));
	}
}

export function formatSessionMarkdown(session: InterviewSession): string {
	const lines: string[] = [
		`# Mock Interview: ${session.templateName}`,
		'',
		`- **Role:** ${session.role} (${session.seniority})`,
		`- **Status:** ${session.status}`,
		`- **Date:** ${session.createdAt}`,
		'',
	];

	if (session.scorecard) {
		const sc = session.scorecard;
		lines.push(`## Overall Score: ${sc.overallScore}/100`, '', sc.summary, '');
		if (sc.rubricScores.length > 0) {
			lines.push('### Rubric Breakdown', '');
			for (const r of sc.rubricScores) {
				lines.push(`- **${r.dimensionName}:** ${r.score}/5 — ${r.summary}`);
			}
			lines.push('');
		}
		if (sc.topStrengths.length > 0) {
			lines.push('### Top Strengths', '');
			for (const s of sc.topStrengths) lines.push(`- ${s}`);
			lines.push('');
		}
		if (sc.topImprovements.length > 0) {
			lines.push('### Areas to Improve', '');
			for (const imp of sc.topImprovements) lines.push(`- ${imp}`);
			lines.push('');
		}
	}

	if (session.questionFeedback.length > 0) {
		lines.push('## Question-by-Question Feedback', '');
		for (const qf of session.questionFeedback) {
			lines.push(`### Q${qf.questionIndex + 1}: ${qf.question} (${qf.score}/5)`, '');
			if (qf.strengths.length > 0) {
				lines.push('**Strengths:**');
				for (const s of qf.strengths) lines.push(`- ${s}`);
			}
			if (qf.gaps.length > 0) {
				lines.push('**Gaps:**');
				for (const g of qf.gaps) lines.push(`- ${g}`);
			}
			if (qf.suggestedFraming) {
				lines.push('', `**Suggested Framing:** ${qf.suggestedFraming}`);
			}
			lines.push('');
		}
	}

	lines.push('## Transcript', '');
	for (const turn of session.turns) {
		const speaker =
			turn.role === 'interviewer'
				? 'Interviewer'
				: turn.role === 'hint'
					? 'Hint'
					: 'Candidate';
		lines.push(`**${speaker}** *(Q${turn.questionIndex + 1} · ${turn.stage})*:`, turn.content, '');
	}

	return lines.join('\n');
}
