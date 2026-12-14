import { parseJson } from '../utils/json.js';
import type { ToolCall } from './openai.js';

export const INLINE_TOOL_CALL_START = '<|tool_call_start|>';
export const INLINE_TOOL_CALL_END = '<|tool_call_end|>';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_.-]*/;
const NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Wraps a streaming `onContentDelta` callback so `<|tool_call_start|>...<|tool_call_end|>` blocks
 * are suppressed from live UI streaming while normal prose streams without delay.
 */
export function createInlineToolCallStreamFilter(onContentDelta?: (text: string) => void): {
	push: (delta: string) => void;
	flush: () => void;
} {
	if (!onContentDelta) {
		return { push: () => {}, flush: () => {} };
	}

	let buffer = '';
	let inToolCall = false;

	const emitOutside = (): void => {
		while (buffer.length > 0) {
			if (inToolCall) {
				const endIdx = buffer.indexOf(INLINE_TOOL_CALL_END);
				if (endIdx < 0) {
					// Keep only enough trailing chars to match a split end tag.
					const keep = INLINE_TOOL_CALL_END.length - 1;
					if (buffer.length > keep) {
						buffer = buffer.slice(buffer.length - keep);
					}
					return;
				}
				buffer = buffer.slice(endIdx + INLINE_TOOL_CALL_END.length);
				inToolCall = false;
				continue;
			}

			const startIdx = buffer.indexOf(INLINE_TOOL_CALL_START);
			if (startIdx >= 0) {
				if (startIdx > 0) {
					onContentDelta(buffer.slice(0, startIdx));
				}
				buffer = buffer.slice(startIdx + INLINE_TOOL_CALL_START.length);
				inToolCall = true;
				continue;
			}

			// Check if the tail of `buffer` could be a prefix of INLINE_TOOL_CALL_START.
			let prefixLen = 0;
			const maxCheck = Math.min(buffer.length, INLINE_TOOL_CALL_START.length - 1);
			for (let len = maxCheck; len >= 1; len--) {
				if (INLINE_TOOL_CALL_START.startsWith(buffer.slice(buffer.length - len))) {
					prefixLen = len;
					break;
				}
			}

			const safeEnd = buffer.length - prefixLen;
			if (safeEnd > 0) {
				onContentDelta(buffer.slice(0, safeEnd));
				buffer = buffer.slice(safeEnd);
			}
			return;
		}
	};

	return {
		push(delta: string): void {
			if (!delta) return;
			buffer += delta;
			emitOutside();
		},
		flush(): void {
			if (!inToolCall && buffer.length > 0) {
				onContentDelta(buffer);
			}
			buffer = '';
			inToolCall = false;
		},
	};
}

/**
 * Extracts inline tool calls from model content:
 * 1. `<|tool_call_start|>...<|tool_call_end|>` blocks (JSON or Python-style calls)
 * 2. Bare, fenced, or `<|python_tag|>`-prefixed JSON tool-call objects emitted by Llama 3.1/3.2
 *    models (e.g. `{"name": "tool_name", "parameters": {...}}`), including repair for malformed
 *    stringified-array quotes.
 *
 * When `allowedToolNames` is provided, bare JSON objects are only extracted if their `name`
 * matches one of the declared tools.
 */
export function extractInlineToolCalls(
	content: string,
	allowedToolNames?: readonly string[],
): {
	content: string;
	toolCalls: ToolCall[];
} {
	if (content.includes(INLINE_TOOL_CALL_START)) {
		return extractTaggedInlineToolCalls(content);
	}

	return extractBareJsonToolCalls(content, allowedToolNames);
}

function extractTaggedInlineToolCalls(content: string): {
	content: string;
	toolCalls: ToolCall[];
} {
	const toolCalls: ToolCall[] = [];
	const parts: string[] = [];
	let cursor = 0;
	let callCounter = 1;

	while (cursor < content.length) {
		const startIdx = content.indexOf(INLINE_TOOL_CALL_START, cursor);
		if (startIdx < 0) {
			parts.push(content.slice(cursor));
			break;
		}

		const afterStart = startIdx + INLINE_TOOL_CALL_START.length;
		const endIdx = content.indexOf(INLINE_TOOL_CALL_END, afterStart);
		const payloadEnd = endIdx >= 0 ? endIdx : content.length;
		const nextCursor = endIdx >= 0 ? endIdx + INLINE_TOOL_CALL_END.length : content.length;

		const rawPayload = content.slice(afterStart, payloadEnd);
		const parsedCalls = parseInlineCallPayload(rawPayload, callCounter);

		if (parsedCalls.length > 0) {
			parts.push(content.slice(cursor, startIdx));
			toolCalls.push(...parsedCalls);
			callCounter += parsedCalls.length;
		} else {
			parts.push(content.slice(cursor, nextCursor));
		}

		cursor = nextCursor;
	}

	if (toolCalls.length === 0) {
		return { content, toolCalls: [] };
	}

	return {
		content: parts.join('').trim(),
		toolCalls,
	};
}

const BARE_TOOL_CALL_START_RE = /\{\s*"(?:name|tool)"\s*:/g;

function extractBareJsonToolCalls(
	content: string,
	allowedToolNames?: readonly string[],
): {
	content: string;
	toolCalls: ToolCall[];
} {
	if (!content.includes('{')) {
		return { content, toolCalls: [] };
	}

	const allowedSet =
		allowedToolNames && allowedToolNames.length > 0 ? new Set(allowedToolNames) : null;
	const toolCalls: ToolCall[] = [];
	const removedRanges: Array<[number, number]> = [];
	let callCounter = 1;

	BARE_TOOL_CALL_START_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = BARE_TOOL_CALL_START_RE.exec(content)) !== null) {
		const startIdx = match.index;
		if (removedRanges.some(([s, e]) => startIdx >= s && startIdx < e)) {
			continue;
		}

		const endIdx = findBalancedJsonObjectEnd(content, startIdx);
		if (endIdx < 0) {
			continue;
		}

		const candidate = content.slice(startIdx, endIdx);
		const parsedCalls = tryParseJsonToolCalls(candidate, callCounter, allowedSet);
		if (parsedCalls.length === 0) {
			continue;
		}

		toolCalls.push(...parsedCalls);
		callCounter += parsedCalls.length;

		// Expand range to also strip optional `<|python_tag|>` or markdown code fences around the call.
		let stripStart = startIdx;
		let stripEnd = endIdx;
		const before = content.slice(0, stripStart);
		const pythonTagMatch = /<\|python_tag\|>\s*$/.exec(before);
		if (pythonTagMatch) {
			stripStart -= pythonTagMatch[0].length;
		}
		const fenceBefore = /```(?:json)?\s*$/i.exec(content.slice(0, stripStart));
		const fenceAfter = /^\s*```/.exec(content.slice(stripEnd));
		if (fenceBefore && fenceAfter) {
			stripStart -= fenceBefore[0].length;
			stripEnd += fenceAfter[0].length;
		}

		removedRanges.push([stripStart, stripEnd]);
		BARE_TOOL_CALL_START_RE.lastIndex = stripEnd;
	}

	if (toolCalls.length === 0) {
		return { content, toolCalls: [] };
	}

	removedRanges.sort((a, b) => a[0] - b[0]);
	let cleaned = '';
	let cursor = 0;
	for (const [start, end] of removedRanges) {
		if (start > cursor) {
			cleaned += content.slice(cursor, start);
		}
		cursor = Math.max(cursor, end);
	}
	if (cursor < content.length) {
		cleaned += content.slice(cursor);
	}

	return {
		content: cleaned.trim(),
		toolCalls,
	};
}

/**
 * Finds the end index (exclusive) of a `{ ... }` block starting at `startIdx`, tolerating
 * malformed quotes inside stringified arrays by tracking brace depth.
 */
function findBalancedJsonObjectEnd(text: string, startIdx: number): number {
	let depth = 0;
	for (let i = startIdx; i < text.length; i++) {
		const ch = text.charAt(i);
		if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return i + 1;
			}
		}
	}
	return -1;
}

/**
 * Parses a loose or malformed stringified string array such as
 * `"[""item one"", ""item with "quotes""]"` into a clean `string[]`.
 */
export function parseLooseStringArray(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed) {
		return [];
	}

	try {
		const parsed = parseJson(trimmed, 'String array');
		if (Array.isArray(parsed)) {
			return parsed.map((item) => String(item).trim()).filter(Boolean);
		}
	} catch {
		// Fall through to lenient extraction
	}

	const inner =
		trimmed.startsWith('[') && trimmed.endsWith(']')
			? trimmed.slice(1, -1).trim()
			: trimmed;
	if (!inner) {
		return [];
	}

	// Split on comma boundaries between quoted items: `", "` / `\"", \""` / `", '`
	const parts = inner.split(/(?:\\"|")+,\s*(?:\\"|")+/);
	return parts
		.map((part) =>
			part
				.trim()
				.replace(/^(?:\\"|")+/, '')
				.replace(/(?:\\"|")+$/, '')
				.replace(/\\"/g, '"')
				.trim(),
		)
		.filter(Boolean);
}

/**
 * Repairs common malformed JSON produced by Llama 3.1/3.2 models when emitting inline tool calls:
 * 1. Stringified or malformed arrays with broken double-quotes (with or without a closing quote
 *    after `]`, e.g. `"strengths": "[""a""", ""b""],"`) are converted into proper JSON arrays.
 * 2. Stray unescaped `"` inside string values are escaped.
 */
function repairMalformedToolJson(raw: string): string {
	// Pass 1: Repair `"key": "[...]"` / `"key": "[...]` / `"key": [...]` array properties.
	const repairedArrays = raw.replace(
		/(:\s*)"?(\[[\s\S]*?\])"?(?=\s*(?:,\s*"[A-Za-z_][A-Za-z0-9_]*"\s*:|\}))/g,
		(_match, colonPrefix: string, arrayText: string) => {
			try {
				const parsed = parseJson(arrayText, 'Tool array argument');
				if (Array.isArray(parsed)) {
					return `${colonPrefix}${JSON.stringify(parsed)}`;
				}
			} catch {
				// Fall through to loose string-array extraction
			}
			const items = parseLooseStringArray(arrayText);
			return `${colonPrefix}${JSON.stringify(items)}`;
		},
	);

	try {
		parseJson(repairedArrays, 'Repaired tool call');
		return repairedArrays;
	} catch {
		// Pass 2: Escape any remaining stray unescaped double quotes inside JSON string values.
		return escapeStrayQuotesInJsonStrings(repairedArrays);
	}
}

function escapeStrayQuotesInJsonStrings(text: string): string {
	let out = '';
	let inString = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text.charAt(i);
		if (!inString) {
			out += ch;
			if (ch === '"') {
				inString = true;
			}
			continue;
		}

		if (ch === '\\' && i + 1 < text.length) {
			out += ch + text.charAt(i + 1);
			i++;
			continue;
		}

		if (ch === '"') {
			// Look ahead to the next non-whitespace character to see if this legitimately closes the string.
			let j = i + 1;
			while (j < text.length && /\s/.test(text.charAt(j))) {
				j++;
			}
			const next = j < text.length ? text.charAt(j) : '';
			if (next === '' || next === ':' || next === ',' || next === '}' || next === ']') {
				inString = false;
				out += ch;
			} else {
				out += '\\"';
			}
			continue;
		}

		out += ch;
	}

	return out;
}

function parseInlineCallPayload(raw: string, startId: number): ToolCall[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];

	const jsonCalls = tryParseJsonToolCalls(trimmed, startId);
	if (jsonCalls.length > 0) {
		return jsonCalls;
	}

	return parsePythonCallList(trimmed, startId);
}

function tryParseJsonToolCalls(
	trimmed: string,
	startId: number,
	allowedToolNames?: ReadonlySet<string> | null,
): ToolCall[] {
	if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
		return [];
	}

	let parsed: unknown;
	try {
		parsed = parseJson(trimmed, 'Inline tool call');
	} catch {
		try {
			parsed = parseJson(repairMalformedToolJson(trimmed), 'Repaired inline tool call');
		} catch {
			return [];
		}
	}

	const items = Array.isArray(parsed) ? parsed : [parsed];
	const calls: ToolCall[] = [];
	let idx = startId;
	for (const item of items) {
		if (!isRecord(item)) continue;
		const name =
			typeof item.name === 'string'
				? item.name
				: typeof item.tool === 'string'
					? item.tool
					: null;
		if (!name) continue;
		if (allowedToolNames && !allowedToolNames.has(name)) {
			continue;
		}
		const hasExplicitArgs =
			'arguments' in item || 'args' in item || 'parameters' in item;
		if (!hasExplicitArgs) {
			continue;
		}
		const rawArgs = item.arguments ?? item.parameters ?? item.args ?? {};
		const argumentsStr =
			typeof rawArgs === 'string' ? rawArgs : JSON.stringify(isRecord(rawArgs) ? rawArgs : {});
		calls.push({
			id: `inline_call_${idx++}`,
			name,
			arguments: argumentsStr,
		});
	}
	return calls;
}

class PythonCallParser {
	private pos = 0;

	constructor(private readonly input: string) {}

	parseAll(startId: number): ToolCall[] {
		const calls: ToolCall[] = [];
		let nextId = startId;

		this.skipWs();
		if (this.peek() === '[') {
			this.pos++;
		}

		while (this.pos < this.input.length) {
			this.skipWsAndCommas();
			if (this.pos >= this.input.length || this.peek() === ']') {
				break;
			}

			const name = this.readIdentifier();
			if (!name) {
				break;
			}
			this.skipWs();
			if (this.peek() !== '(') {
				break;
			}
			this.pos++; // consume '('

			let currentName: string | null = name;
			while (currentName !== null) {
				const { args, nextCallName } = this.parseCallArgs();
				calls.push({
					id: `inline_call_${nextId++}`,
					name: currentName,
					arguments: JSON.stringify(args),
				});
				currentName = nextCallName;
			}
		}

		return calls;
	}

	private parseCallArgs(): { args: Record<string, unknown>; nextCallName: string | null } {
		const args: Record<string, unknown> = {};

		while (this.pos < this.input.length) {
			this.skipWs();
			const ch = this.peek();
			if (ch === ')') {
				this.pos++;
				return { args, nextCallName: null };
			}
			if (ch === ']' || ch === '') {
				return { args, nextCallName: null };
			}
			if (ch === ',') {
				this.pos++;
				continue;
			}

			const key =
				ch === '"' || ch === "'" ? this.readQuotedString() : this.readIdentifier();
			if (!key) {
				return { args, nextCallName: null };
			}

			this.skipWs();
			// Recovery: model omitted ')' on previous call and started another `func(...)`.
			if (this.peek() === '(') {
				this.pos++;
				return { args, nextCallName: key };
			}

			if (this.peek() !== '=') {
				return { args, nextCallName: null };
			}
			this.pos++; // consume '='
			this.skipWs();

			args[key] = this.readValue();

			this.skipWs();
			if (this.peek() === ',') {
				this.pos++;
			}
		}

		return { args, nextCallName: null };
	}

	private readValue(): unknown {
		const ch = this.peek();
		if (ch === '{' || ch === '[') {
			return this.readComposite();
		}
		if (ch === '"' || ch === "'") {
			return this.readQuotedString();
		}
		return this.readPrimitive();
	}

	private readComposite(): unknown {
		const start = this.pos;
		const stack: string[] = [];
		let quote: string | null = null;

		while (this.pos < this.input.length) {
			const ch = this.input.charAt(this.pos);
			this.pos++;

			if (quote !== null) {
				if (ch === '\\') {
					this.pos++;
				} else if (ch === quote) {
					quote = null;
				}
				continue;
			}

			if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === '{') {
				stack.push('}');
			} else if (ch === '[') {
				stack.push(']');
			} else if (ch === '}' || ch === ']') {
				if (stack.length > 0 && stack[stack.length - 1] === ch) {
					stack.pop();
					if (stack.length === 0) {
						break;
					}
				} else if (stack.length === 0) {
					this.pos--;
					break;
				}
			}
		}

		const slice = this.input.slice(start, this.pos);
		try {
			return parseJson(slice, 'Inline tool argument');
		} catch {
			try {
				return parseJson(normalizePythonJson(slice), 'Inline tool argument');
			} catch {
				return slice;
			}
		}
	}

	private readQuotedString(): string {
		const quote = this.peek();
		if (quote !== '"' && quote !== "'") return '';
		const start = this.pos;
		this.pos++;
		let out = '';

		while (this.pos < this.input.length) {
			const ch = this.input.charAt(this.pos);
			this.pos++;
			if (ch === '\\' && this.pos < this.input.length) {
				const esc = this.input.charAt(this.pos);
				this.pos++;
				switch (esc) {
					case 'n':
						out += '\n';
						break;
					case 'r':
						out += '\r';
						break;
					case 't':
						out += '\t';
						break;
					case '\\':
					case '"':
					case "'":
						out += esc;
						break;
					default:
						out += esc;
						break;
				}
				continue;
			}
			if (ch === quote) {
				if (quote === '"') {
					try {
						const parsed = parseJson(this.input.slice(start, this.pos), 'Inline tool string');
						if (typeof parsed === 'string') return parsed;
					} catch {
						// Fall back to manually unescaped string.
					}
				}
				return out;
			}
			out += ch;
		}
		return out;
	}

	private readPrimitive(): unknown {
		const start = this.pos;
		while (this.pos < this.input.length) {
			const ch = this.input.charAt(this.pos);
			if (ch === ',' || ch === ')' || ch === ']' || /\s/.test(ch)) {
				break;
			}
			this.pos++;
		}
		const token = this.input.slice(start, this.pos);
		if (token === 'true' || token === 'True') return true;
		if (token === 'false' || token === 'False') return false;
		if (token === 'null' || token === 'None') return null;
		if (NUMBER_RE.test(token)) return Number(token);
		return token;
	}

	private readIdentifier(): string {
		const match = IDENTIFIER_RE.exec(this.input.slice(this.pos));
		if (!match) return '';
		this.pos += match[0].length;
		return match[0];
	}

	private skipWs(): void {
		while (this.pos < this.input.length && /\s/.test(this.input.charAt(this.pos))) {
			this.pos++;
		}
	}

	private skipWsAndCommas(): void {
		while (this.pos < this.input.length) {
			const ch = this.input.charAt(this.pos);
			if (ch === ',' || /\s/.test(ch)) {
				this.pos++;
			} else {
				break;
			}
		}
	}

	private peek(): string {
		return this.pos < this.input.length ? this.input.charAt(this.pos) : '';
	}
}

function parsePythonCallList(trimmed: string, startId: number): ToolCall[] {
	return new PythonCallParser(trimmed).parseAll(startId);
}

/** Converts Python-style single-quoted strings and True/False/None outside double-quoted strings into JSON. */
function normalizePythonJson(text: string): string {
	let out = '';
	let i = 0;

	while (i < text.length) {
		const ch = text.charAt(i);
		if (ch === '"') {
			out += ch;
			i++;
			while (i < text.length) {
				const sc = text.charAt(i);
				out += sc;
				i++;
				if (sc === '\\' && i < text.length) {
					out += text.charAt(i);
					i++;
				} else if (sc === '"') {
					break;
				}
			}
			continue;
		}
		if (ch === "'") {
			out += '"';
			i++;
			while (i < text.length) {
				const sc = text.charAt(i);
				i++;
				if (sc === '\\' && i < text.length) {
					const esc = text.charAt(i);
					i++;
					out += esc === "'" ? "'" : `\\${esc}`;
				} else if (sc === "'") {
					break;
				} else if (sc === '"') {
					out += '\\"';
				} else {
					out += sc;
				}
			}
			out += '"';
			continue;
		}
		if (/[A-Za-z_]/.test(ch)) {
			const match = IDENTIFIER_RE.exec(text.slice(i));
			if (match) {
				const word = match[0];
				if (word === 'True') out += 'true';
				else if (word === 'False') out += 'false';
				else if (word === 'None') out += 'null';
				else out += word;
				i += word.length;
				continue;
			}
		}
		out += ch;
		i++;
	}

	return out;
}
