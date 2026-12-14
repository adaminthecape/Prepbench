/**
 * Cloudflare Worker proxy for PrepBench Cloud Demo AI.
 *
 * Security & cost controls:
 * - Strict CORS allowlist (`ALLOWED_ORIGINS`)
 * - Optional Turnstile + HMAC-SHA256 short-lived session token verification
 * - Optional native per-IP rate limiting (`RATE_LIMITER`) keyed on SHA-256(IP)
 * - Bounded request body reads (`MAX_BODY_BYTES`), message count & `max_tokens` clamping
 * - Strict model allowlist (`ALLOWED_MODELS`)
 * - Zero prompt, payload, or raw-IP logging
 */

export interface AiBinding {
	run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface RateLimitBinding {
	limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
	AI: AiBinding;
	RATE_LIMITER?: RateLimitBinding;
	ALLOWED_ORIGINS?: string;
	ALLOWED_MODELS?: string;
	MAX_BODY_BYTES?: string;
	MAX_MESSAGES?: string;
	MAX_TOKENS?: string;
	SESSION_TTL_SECONDS?: string;
	TURNSTILE_SECRET_KEY?: string;
	SESSION_SIGNING_SECRET?: string;
}

interface ChatCompletionRequestBody {
	model?: unknown;
	messages?: unknown;
	tools?: unknown;
	stream?: unknown;
	max_tokens?: unknown;
	temperature?: unknown;
}

interface TurnstileVerifyResponse {
	success?: boolean;
}

const DEFAULT_ALLOWED_MODELS = [
	'@cf/meta/llama-3.1-8b-instruct-fast',
	'@cf/meta/llama-3.2-3b-instruct',
	'@cf/meta/llama-3.2-1b-instruct',
];

const DEFAULT_MAX_BODY_BYTES = 65_536;
const DEFAULT_MAX_MESSAGES = 30;
const DEFAULT_MAX_TOKENS = 1024;
const DEFAULT_SESSION_TTL_SECONDS = 900;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function parseCsv(value: string | undefined): string[] {
	if (!value) {
		return [];
	}
	return value
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(value ?? '', 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getAllowedOrigins(env: Env): Set<string> {
	return new Set(parseCsv(env.ALLOWED_ORIGINS));
}

function getAllowedModels(env: Env): string[] {
	const configured = parseCsv(env.ALLOWED_MODELS);
	return configured.length > 0 ? configured : DEFAULT_ALLOWED_MODELS;
}

function corsHeaders(origin: string | null): Record<string, string> {
	const headers: Record<string, string> = {
		Vary: 'Origin',
		'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Demo-Session',
		'Access-Control-Max-Age': '86400',
	};
	if (origin) {
		headers['Access-Control-Allow-Origin'] = origin;
	}
	return headers;
}

function jsonResponse(
	body: unknown,
	status: number,
	origin: string | null,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			...corsHeaders(origin),
			...extraHeaders,
		},
	});
}

function errorResponse(
	status: number,
	code: string,
	message: string,
	origin: string | null,
): Response {
	return jsonResponse(
		{
			code,
			error: { code, message },
		},
		status,
		origin,
	);
}

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Uint8Array | null {
	try {
		const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
		const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
		const binary = atob(padded);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return null;
	}
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify'],
	);
}

/** Mints a short-lived HMAC-SHA256 signed session token containing only timestamps. */
export async function signSessionToken(
	secret: string,
	ttlSeconds: number,
	nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
	const payload = base64UrlEncode(
		encoder.encode(JSON.stringify({ iat: nowSeconds, exp: nowSeconds + ttlSeconds })),
	);
	const key = await importHmacKey(secret);
	const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
	const signature = base64UrlEncode(new Uint8Array(sigBuffer));
	return `${payload}.${signature}`;
}

/** Verifies an HMAC-SHA256 signed session token and checks its expiration timestamp. */
export async function verifySessionToken(
	token: string,
	secret: string,
	nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
	const parts = token.split('.');
	if (parts.length !== 2) {
		return false;
	}
	const [payloadPart, sigPart] = parts;
	if (!payloadPart || !sigPart) {
		return false;
	}
	const sigBytes = base64UrlDecode(sigPart);
	const payloadBytes = base64UrlDecode(payloadPart);
	if (!sigBytes || !payloadBytes) {
		return false;
	}
	const key = await importHmacKey(secret);
	const validSig = await crypto.subtle.verify(
		'HMAC',
		key,
		sigBytes.buffer as ArrayBuffer,
		encoder.encode(payloadPart),
	);
	if (!validSig) {
		return false;
	}
	try {
		const parsed = JSON.parse(decoder.decode(payloadBytes)) as { exp?: unknown };
		return typeof parsed.exp === 'number' && parsed.exp > nowSeconds;
	} catch {
		return false;
	}
}

async function hashRateLimitKey(rawIp: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(rawIp));
	return base64UrlEncode(new Uint8Array(digest)).slice(0, 32);
}

async function readBoundedText(
	request: Request,
	maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
	const contentLength = request.headers.get('content-length');
	if (contentLength) {
		const declared = Number.parseInt(contentLength, 10);
		if (Number.isFinite(declared) && declared > maxBytes) {
			return { ok: false };
		}
	}

	if (!request.body) {
		return { ok: true, text: '' };
	}

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				return { ok: false };
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { ok: true, text: decoder.decode(combined) };
}

function isDailyQuotaError(err: unknown): boolean {
	const message = (err instanceof Error ? err.message : String(err)).toLowerCase();
	return (
		message.includes('daily') ||
		message.includes('neuron') ||
		message.includes('quota') ||
		message.includes('3036') ||
		message.includes('rate limit') ||
		message.includes('429')
	);
}

function normalizeNonStreamingResult(model: string, raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === 'object' && 'choices' in raw && Array.isArray((raw as { choices: unknown }).choices)) {
		return raw as Record<string, unknown>;
	}

	const obj = (raw && typeof raw === 'object' ? raw : {}) as {
		response?: unknown;
		tool_calls?: Array<{
			id?: string;
			name?: string;
			arguments?: unknown;
			function?: { name?: string; arguments?: unknown };
		}>;
	};

	const content = typeof obj.response === 'string' ? obj.response : '';
	const toolCalls = Array.isArray(obj.tool_calls)
		? obj.tool_calls.map((call, index) => {
				const name = call.function?.name ?? call.name ?? '';
				const rawArgs = call.function?.arguments ?? call.arguments ?? {};
				const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);
				return {
					id: call.id ?? `call_${index + 1}`,
					type: 'function',
					function: { name, arguments: args },
				};
			})
		: undefined;

	return {
		id: `chatcmpl_${crypto.randomUUID()}`,
		object: 'chat.completion',
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [
			{
				index: 0,
				message: {
					role: 'assistant',
					content,
					...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
				},
				finish_reason: toolCalls && toolCalls.length > 0 ? 'tool_calls' : 'stop',
			},
		],
	};
}

/**
 * Normalizes a Workers AI SSE stream into OpenAI-compatible `chat.completion.chunk` SSE events.
 * Passes through chunks that already contain `choices`, and wraps `{ response }` chunks.
 */
function toOpenAiSseStream(
	source: ReadableStream<Uint8Array>,
	model: string,
): ReadableStream<Uint8Array> {
	const completionId = `chatcmpl_${crypto.randomUUID()}`;
	const created = Math.floor(Date.now() / 1000);
	const streamDecoder = new TextDecoder();
	let buffer = '';

	return new ReadableStream<Uint8Array>({
		async start(controller) {
			const reader = source.getReader();
			let sentDone = false;

			const emitLine = (rawLine: string) => {
				const line = rawLine.trim();
				if (!line || !line.startsWith('data:')) {
					return;
				}
				const payload = line.slice('data:'.length).trim();
				if (!payload) {
					return;
				}
				if (payload === '[DONE]') {
					if (!sentDone) {
						sentDone = true;
						controller.enqueue(encoder.encode('data: [DONE]\n\n'));
					}
					return;
				}
				try {
					const parsed = JSON.parse(payload) as {
						choices?: unknown;
						response?: unknown;
					};
					if (Array.isArray(parsed.choices)) {
						controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
						return;
					}
					if (typeof parsed.response === 'string' && parsed.response.length > 0) {
						const chunk = {
							id: completionId,
							object: 'chat.completion.chunk',
							created,
							model,
							choices: [
								{
									index: 0,
									delta: { content: parsed.response },
									finish_reason: null,
								},
							],
						};
						controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
					}
				} catch {
					// Skip malformed SSE lines
				}
			};

			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) {
						break;
					}
					buffer += streamDecoder.decode(value, { stream: true });
					const lines = buffer.split(/\r?\n/);
					buffer = lines.pop() ?? '';
					for (const line of lines) {
						emitLine(line);
					}
				}
				buffer += streamDecoder.decode();
				if (buffer.trim()) {
					for (const line of buffer.split(/\r?\n/)) {
						emitLine(line);
					}
				}
				if (!sentDone) {
					controller.enqueue(encoder.encode('data: [DONE]\n\n'));
				}
				controller.close();
			} catch (err) {
				controller.error(err);
			} finally {
				reader.releaseLock();
			}
		},
	});
}

async function handleAuthSession(
	request: Request,
	env: Env,
	origin: string | null,
	fetchImpl: typeof fetch,
): Promise<Response> {
	if (!env.TURNSTILE_SECRET_KEY || !env.SESSION_SIGNING_SECRET) {
		return errorResponse(503, 'turnstile_not_configured', 'Turnstile is not enabled on this proxy.', origin);
	}

	const maxBytes = Math.min(parsePositiveInt(env.MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES), 8192);
	const bodyResult = await readBoundedText(request, maxBytes);
	if (!bodyResult.ok) {
		return errorResponse(413, 'payload_too_large', 'Request body exceeds maximum allowed size.', origin);
	}

	let turnstileToken = '';
	try {
		const parsed = JSON.parse(bodyResult.text) as { turnstileToken?: unknown };
		if (typeof parsed.turnstileToken === 'string') {
			turnstileToken = parsed.turnstileToken.trim();
		}
	} catch {
		return errorResponse(400, 'invalid_json', 'Request body must be valid JSON.', origin);
	}

	if (!turnstileToken) {
		return errorResponse(400, 'missing_turnstile_token', 'turnstileToken is required.', origin);
	}

	const form = new URLSearchParams();
	form.set('secret', env.TURNSTILE_SECRET_KEY);
	form.set('response', turnstileToken);
	const remoteIp = request.headers.get('CF-Connecting-IP');
	if (remoteIp) {
		form.set('remoteip', remoteIp);
	}

	const verifyRes = await fetchImpl(TURNSTILE_VERIFY_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: form.toString(),
	});

	if (!verifyRes.ok) {
		return errorResponse(502, 'turnstile_unavailable', 'Turnstile verification service error.', origin);
	}

	const verifyJson = (await verifyRes.json()) as TurnstileVerifyResponse;
	if (!verifyJson.success) {
		return errorResponse(401, 'turnstile_failed', 'Turnstile verification failed.', origin);
	}

	const ttlSeconds = parsePositiveInt(env.SESSION_TTL_SECONDS, DEFAULT_SESSION_TTL_SECONDS);
	const token = await signSessionToken(env.SESSION_SIGNING_SECRET, ttlSeconds);
	return jsonResponse({ token, expiresIn: ttlSeconds }, 200, origin);
}

async function handleChatCompletions(
	request: Request,
	env: Env,
	origin: string | null,
): Promise<Response> {
	// Optional Turnstile + HMAC session verification
	if (env.TURNSTILE_SECRET_KEY && env.SESSION_SIGNING_SECRET) {
		const sessionToken = request.headers.get('X-Demo-Session')?.trim() ?? '';
		const valid = sessionToken
			? await verifySessionToken(sessionToken, env.SESSION_SIGNING_SECRET)
			: false;
		if (!valid) {
			return errorResponse(
				401,
				'invalid_session',
				'Missing or expired demo session token.',
				origin,
			);
		}
	}

	// Optional native per-IP rate limiting (hashed key; never logs raw IP)
	if (env.RATE_LIMITER) {
		const rawIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
		const key = await hashRateLimitKey(rawIp);
		const { success } = await env.RATE_LIMITER.limit({ key });
		if (!success) {
			return errorResponse(429, 'rate_limited', 'Too many requests. Please wait a moment.', origin);
		}
	}

	const maxBodyBytes = parsePositiveInt(env.MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES);
	const bodyResult = await readBoundedText(request, maxBodyBytes);
	if (!bodyResult.ok) {
		return errorResponse(
			413,
			'payload_too_large',
			`Request body exceeds the ${maxBodyBytes}-byte limit.`,
			origin,
		);
	}

	let payload: ChatCompletionRequestBody;
	try {
		payload = JSON.parse(bodyResult.text) as ChatCompletionRequestBody;
	} catch {
		return errorResponse(400, 'invalid_json', 'Request body must be valid JSON.', origin);
	}

	const allowedModels = getAllowedModels(env);
	const model = typeof payload.model === 'string' ? payload.model.trim() : '';
	if (!model || !allowedModels.includes(model)) {
		return errorResponse(
			400,
			'model_not_allowed',
			'Requested model is not permitted by this demo proxy.',
			origin,
		);
	}

	const maxMessages = parsePositiveInt(env.MAX_MESSAGES, DEFAULT_MAX_MESSAGES);
	if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
		return errorResponse(400, 'invalid_messages', 'messages must be a non-empty array.', origin);
	}
	if (payload.messages.length > maxMessages) {
		return errorResponse(
			413,
			'too_many_messages',
			`At most ${maxMessages} messages are allowed per request.`,
			origin,
		);
	}

	const maxTokensCap = parsePositiveInt(env.MAX_TOKENS, DEFAULT_MAX_TOKENS);
	const requestedMaxTokens =
		typeof payload.max_tokens === 'number' && Number.isFinite(payload.max_tokens)
			? Math.floor(payload.max_tokens)
			: maxTokensCap;
	const clampedMaxTokens = Math.max(1, Math.min(requestedMaxTokens, maxTokensCap));

	const tools = Array.isArray(payload.tools) && payload.tools.length > 0 ? payload.tools : undefined;
	const stream = Boolean(payload.stream) && !tools;

	const aiInput: Record<string, unknown> = {
		messages: payload.messages,
		max_tokens: clampedMaxTokens,
		stream,
		...(tools ? { tools } : {}),
		...(typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)
			? { temperature: Math.max(0, Math.min(payload.temperature, 2)) }
			: {}),
	};

	try {
		const result = await env.AI.run(model, aiInput);
		if (stream && result instanceof ReadableStream) {
			const openAiStream = toOpenAiSseStream(result as ReadableStream<Uint8Array>, model);
			return new Response(openAiStream, {
				status: 200,
				headers: {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					...corsHeaders(origin),
				},
			});
		}
		return jsonResponse(normalizeNonStreamingResult(model, result), 200, origin);
	} catch (err) {
		if (isDailyQuotaError(err)) {
			console.warn(JSON.stringify({ event: 'chat_quota_exceeded', model }));
			return errorResponse(
				429,
				'daily_quota_exceeded',
				'Daily free-tier AI quota reached. Resets at 00:00 UTC.',
				origin,
			);
		}
		console.error(JSON.stringify({ event: 'chat_upstream_error', model }));
		return errorResponse(502, 'upstream_error', 'Cloudflare Workers AI request failed.', origin);
	}
}

export async function handleRequest(
	request: Request,
	env: Env,
	fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<Response> {
	const allowedOrigins = getAllowedOrigins(env);
	const requestOrigin = request.headers.get('Origin');

	if (requestOrigin && !allowedOrigins.has(requestOrigin)) {
		return errorResponse(403, 'origin_not_allowed', 'Origin is not allowed.', null);
	}

	const corsOrigin = requestOrigin && allowedOrigins.has(requestOrigin) ? requestOrigin : null;

	if (request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: corsHeaders(corsOrigin),
		});
	}

	const url = new URL(request.url);
	const path = url.pathname.replace(/\/+$/, '') || '/';

	if (request.method === 'GET' && path === '/health') {
		return jsonResponse({ ok: true }, 200, corsOrigin);
	}

	if (request.method === 'GET' && path === '/v1/models') {
		const models = getAllowedModels(env).map((id) => ({
			id,
			object: 'model',
			owned_by: 'cloudflare-workers-ai',
		}));
		return jsonResponse({ object: 'list', data: models }, 200, corsOrigin);
	}

	if (request.method === 'POST' && path === '/auth/session') {
		return handleAuthSession(request, env, corsOrigin, fetchImpl);
	}

	if (request.method === 'POST' && path === '/v1/chat/completions') {
		return handleChatCompletions(request, env, corsOrigin);
	}

	return errorResponse(404, 'not_found', 'Endpoint not found.', corsOrigin);
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		return handleRequest(request, env);
	},
};
