import { CLOUD_DEMO_MODEL_PRESETS, DEFAULT_CLOUD_DEMO_MODEL } from '../../core/llm/cloud-demo.js';
import type {
	ChatMessage,
	ChatReply,
	ChatRequest,
	LlmClient,
	ModelListRequest,
	ToolCall,
	ToolDefinition,
} from '../../core/llm/openai.js';
import { PipelineError } from '../../core/utils/errors.js';

export interface CloudDemoClientOptions {
	/** Base URL of the deployed Cloudflare Worker proxy (e.g. `https://prepbench-demo-ai-proxy.example.workers.dev`). */
	baseUrl: string;
	/** Optional callback returning a Turnstile-verified HMAC session token for `X-Demo-Session`. */
	getSessionToken?: () => Promise<string | null>;
	/** Optional callback invoked when the proxy rejects a session token with HTTP 401. */
	invalidateSessionToken?: () => void;
	/** Optional custom model list; defaults to `CLOUD_DEMO_MODEL_PRESETS`. */
	models?: readonly string[];
	/** Optional fetch implementation (primarily for unit testing). */
	fetchImpl?: typeof fetch;
}

interface WireMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string;
	tool_call_id?: string;
	tool_calls?: Array<{
		id: string;
		type: 'function';
		function: { name: string; arguments: string };
	}>;
}

interface WireTool {
	type: 'function';
	function: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
	};
}

interface WireErrorBody {
	code?: string;
	error?: string | { message?: string; code?: string };
	message?: string;
}

interface WireToolCallFragment {
	index?: number;
	id?: string;
	function?: {
		name?: string;
		arguments?: unknown;
	};
}

interface WireChoiceDelta {
	content?: string | null;
	reasoning?: string | null;
	reasoning_content?: string | null;
	tool_calls?: WireToolCallFragment[];
}

interface WireStreamChunk {
	choices?: Array<{
		delta?: WireChoiceDelta;
		message?: WireChoiceDelta;
	}>;
}

interface WireCompletionResponse {
	choices?: Array<{
		message?: {
			content?: string | null;
			reasoning?: string | null;
			reasoning_content?: string | null;
			tool_calls?: WireToolCallFragment[];
		};
	}>;
}

function toWireMessage(message: ChatMessage): WireMessage {
	switch (message.role) {
		case 'assistant':
			return {
				role: 'assistant',
				content: message.content,
				...(message.toolCalls && message.toolCalls.length > 0
					? {
							tool_calls: message.toolCalls.map((call) => ({
								id: call.id,
								type: 'function' as const,
								function: { name: call.name, arguments: call.arguments },
							})),
						}
					: {}),
			};
		case 'tool':
			return {
				role: 'tool',
				tool_call_id: message.toolCallId,
				content: message.content,
			};
		case 'system':
		case 'user':
			return {
				role: message.role,
				content: message.content,
			};
	}
}

function toWireTool(tool: ToolDefinition): WireTool {
	return {
		type: 'function',
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		},
	};
}

function normalizeArguments(raw: unknown): string {
	if (typeof raw === 'string') {
		return raw;
	}
	if (raw === undefined || raw === null) {
		return '';
	}
	try {
		return JSON.stringify(raw);
	} catch {
		return String(raw);
	}
}

function extractErrorDetails(rawText: string): { code?: string; message?: string } {
	if (!rawText.trim()) {
		return {};
	}
	try {
		const parsed = JSON.parse(rawText) as WireErrorBody;
		const nested = typeof parsed.error === 'object' && parsed.error !== null ? parsed.error : undefined;
		const code = parsed.code ?? nested?.code;
		const message =
			parsed.message ??
			nested?.message ??
			(typeof parsed.error === 'string' ? parsed.error : undefined);
		return { code, message };
	} catch {
		return { message: rawText.slice(0, 200) };
	}
}

function toFriendlyHttpError(status: number, rawBody: string): PipelineError {
	const { code, message } = extractErrorDetails(rawBody);
	if (status === 429) {
		if (code === 'daily_quota_exceeded') {
			return new PipelineError(
				'The shared Cloud Demo AI daily free quota has been reached (resets at 00:00 UTC). Switch back to local In-Browser AI or try again tomorrow.',
			);
		}
		return new PipelineError(
			'Cloud Demo AI is temporarily rate-limited. Please wait a moment and try again.',
		);
	}
	if (status === 413) {
		return new PipelineError(
			'This request is too large for Cloud Demo AI. Try shortening your message or clearing chat history.',
		);
	}
	if (status === 401 || status === 403) {
		return new PipelineError(
			message || 'Cloud Demo AI verification failed or expired. Please try again.',
		);
	}
	const suffix = message ? `: ${message.slice(0, 200)}` : '';
	return new PipelineError(`Cloud Demo AI returned HTTP ${status}${suffix}`);
}

/**
 * Browser `LlmClient` for the opt-in Cloudflare Workers AI demo proxy.
 * Uses keyless requests (no API keys) with optional Turnstile-backed `X-Demo-Session` tokens,
 * OpenAI-compatible SSE streaming, and non-streaming JSON tool-call fallback.
 */
export class BrowserCloudDemoLlmClient implements LlmClient {
	private readonly baseUrl: string;
	private readonly getSessionToken?: () => Promise<string | null>;
	private readonly invalidateSessionToken?: () => void;
	private readonly models: readonly string[];
	private readonly fetchImpl: typeof fetch;

	constructor(options: CloudDemoClientOptions) {
		this.baseUrl = options.baseUrl.replace(/\/+$/, '');
		this.getSessionToken = options.getSessionToken;
		this.invalidateSessionToken = options.invalidateSessionToken;
		this.models =
			options.models && options.models.length > 0
				? [...options.models]
				: CLOUD_DEMO_MODEL_PRESETS.map((preset) => preset.id);
		this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
	}

	async listModels(_request: ModelListRequest): Promise<string[]> {
		return [...this.models];
	}

	async chat(request: ChatRequest): Promise<ChatReply> {
		const controller = new AbortController();
		const timeoutMs = Math.max(1000, request.timeoutMs || 60_000);
		const timer = setTimeout(() => controller.abort(), timeoutMs);

		try {
			const headers: Record<string, string> = {
				'Content-Type': 'application/json',
				Accept: 'text/event-stream, application/json',
			};
			if (this.getSessionToken) {
				const token = await this.getSessionToken();
				if (token) {
					headers['X-Demo-Session'] = token;
				}
			}

			const wantStream = Boolean(request.onContentDelta) && request.tools.length === 0;
			const body: Record<string, unknown> = {
				model: request.model || DEFAULT_CLOUD_DEMO_MODEL,
				messages: request.messages.map(toWireMessage),
				stream: wantStream,
				...(request.tools.length > 0 ? { tools: request.tools.map(toWireTool) } : {}),
			};

			let response: Response;
			try {
				response = await this.fetchImpl(`${this.baseUrl}/v1/chat/completions`, {
					method: 'POST',
					headers,
					body: JSON.stringify(body),
					signal: controller.signal,
				});
			} catch (err) {
				if (controller.signal.aborted) {
					throw new PipelineError(`Cloud Demo AI did not respond within ${timeoutMs} ms.`);
				}
				const detail = err instanceof Error ? err.message : String(err);
				throw new PipelineError(`Cannot reach Cloud Demo AI proxy (${detail}).`);
			}

			if (!response.ok) {
				if (response.status === 401) {
					this.invalidateSessionToken?.();
				}
				const errorText = await response.text().catch(() => '');
				throw toFriendlyHttpError(response.status, errorText);
			}

			const contentType = response.headers.get('content-type') ?? '';
			if (contentType.includes('text/event-stream') && response.body) {
				return await this.readSseStream(response.body, request.onContentDelta);
			}

			const json = (await response.json()) as WireCompletionResponse;
			return this.parseJsonResponse(json, request.onContentDelta, request.tools.length > 0);
		} catch (err) {
			if (err instanceof PipelineError) {
				throw err;
			}
			if (controller.signal.aborted) {
				throw new PipelineError(`Cloud Demo AI did not respond within ${timeoutMs} ms.`);
			}
			const detail = err instanceof Error ? err.message : String(err);
			throw new PipelineError(`Cloud Demo AI request failed: ${detail}`);
		} finally {
			clearTimeout(timer);
		}
	}

	private parseJsonResponse(
		json: WireCompletionResponse,
		onContentDelta?: (text: string) => void,
		hasTools = false,
	): ChatReply {
		const message = json.choices?.[0]?.message;
		if (!message) {
			throw new PipelineError('Cloud Demo AI returned an unexpected response.');
		}
		const content = typeof message.content === 'string' ? message.content : '';
		const reasoning =
			typeof message.reasoning === 'string' && message.reasoning
				? message.reasoning
				: typeof message.reasoning_content === 'string' && message.reasoning_content
					? message.reasoning_content
					: null;
		const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call, index) => ({
			id: call.id || `call_${index + 1}`,
			name: call.function?.name ?? '',
			arguments: normalizeArguments(call.function?.arguments),
		}));

		// Avoid flashing raw inline JSON tool calls to the UI before RoutingLlmClient extracts them.
		const looksLikeInlineToolCall =
			hasTools &&
			toolCalls.length === 0 &&
			/^\s*(?:```(?:json)?\s*)?(?:<\|python_tag\|>\s*)?\{\s*"(?:name|tool)"\s*:/i.test(content);

		if (content && onContentDelta && !looksLikeInlineToolCall) {
			onContentDelta(content);
		}

		return {
			content,
			reasoning,
			reasoningTokens: null,
			toolCalls,
		};
	}

	private async readSseStream(
		body: ReadableStream<Uint8Array>,
		onContentDelta?: (text: string) => void,
	): Promise<ChatReply> {
		const reader = body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		let content = '';
		let reasoning: string | null = null;
		let sawChoice = false;
		const partials = new Map<number, ToolCall>();

		const processLine = (rawLine: string): boolean => {
			const line = rawLine.trim();
			if (!line || line.startsWith(':')) {
				return false;
			}
			if (!line.startsWith('data:')) {
				return false;
			}
			const payload = line.slice('data:'.length).trim();
			if (!payload) {
				return false;
			}
			if (payload === '[DONE]') {
				return true;
			}

			let chunk: WireStreamChunk;
			try {
				chunk = JSON.parse(payload) as WireStreamChunk;
			} catch {
				return false;
			}

			const choice = chunk.choices?.[0];
			const delta = choice?.delta ?? choice?.message;
			if (!delta) {
				return false;
			}
			sawChoice = true;

			if (typeof delta.content === 'string' && delta.content.length > 0) {
				content += delta.content;
				onContentDelta?.(delta.content);
			}
			const reasoningPart =
				typeof delta.reasoning === 'string' && delta.reasoning.length > 0
					? delta.reasoning
					: typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
						? delta.reasoning_content
						: null;
			if (reasoningPart) {
				reasoning = (reasoning ?? '') + reasoningPart;
			}
			for (let i = 0; i < (delta.tool_calls?.length ?? 0); i++) {
				const fragment = delta.tool_calls![i]!;
				const index = fragment.index ?? i;
				const partial = partials.get(index) ?? {
					id: fragment.id || `call_${index + 1}`,
					name: '',
					arguments: '',
				};
				if (fragment.id) {
					partial.id = fragment.id;
				}
				if (fragment.function?.name) {
					partial.name += fragment.function.name;
				}
				if (fragment.function?.arguments !== undefined) {
					partial.arguments += normalizeArguments(fragment.function.arguments);
				}
				partials.set(index, partial);
			}
			return false;
		};

		try {
			let doneReading = false;
			while (!doneReading) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split(/\r?\n/);
				buffer = lines.pop() ?? '';
				for (const line of lines) {
					if (processLine(line)) {
						doneReading = true;
						break;
					}
				}
			}
			buffer += decoder.decode();
			if (buffer.trim()) {
				for (const line of buffer.split(/\r?\n/)) {
					if (processLine(line)) {
						break;
					}
				}
			}
		} finally {
			reader.releaseLock();
		}

		if (!sawChoice && !content && partials.size === 0) {
			throw new PipelineError('Cloud Demo AI returned an empty stream.');
		}

		const toolCalls = [...partials.entries()]
			.sort(([a], [b]) => a - b)
			.map(([, call]) => call);

		return {
			content,
			reasoning,
			reasoningTokens: null,
			toolCalls,
		};
	}
}

/** Creates a `BrowserCloudDemoLlmClient` backed by the configured Cloudflare Workers AI proxy. */
export function createCloudDemoLlmClient(options: CloudDemoClientOptions): LlmClient {
	return new BrowserCloudDemoLlmClient(options);
}
