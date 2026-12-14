import { describe, expect, it, vi } from 'vitest';
import {
	handleRequest,
	signSessionToken,
	verifySessionToken,
	type Env,
} from '../workers/demo-ai-proxy/src/index.js';

const ALLOWED_ORIGIN = 'https://example.github.io';
const DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

function makeEnv(overrides: Partial<Env> = {}): Env {
	return {
		AI: {
			run: vi.fn().mockResolvedValue({ response: 'Hello from Workers AI!' }),
		},
		ALLOWED_ORIGINS: `${ALLOWED_ORIGIN},http://localhost:5173`,
		ALLOWED_MODELS: `${DEFAULT_MODEL},@cf/meta/llama-3.2-3b-instruct`,
		MAX_BODY_BYTES: '4096',
		MAX_MESSAGES: '5',
		MAX_TOKENS: '256',
		SESSION_TTL_SECONDS: '900',
		...overrides,
	};
}

describe('demo-ai-proxy worker', () => {
	it('enforces strict CORS allowlist and handles OPTIONS preflight', async () => {
		const env = makeEnv();

		const blocked = await handleRequest(
			new Request('https://proxy.example/health', {
				headers: { Origin: 'https://evil.example' },
			}),
			env,
		);
		expect(blocked.status).toBe(403);

		const preflight = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'OPTIONS',
				headers: { Origin: ALLOWED_ORIGIN },
			}),
			env,
		);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
	});

	it('lists allowed models on GET /v1/models', async () => {
		const env = makeEnv();
		const res = await handleRequest(
			new Request('https://proxy.example/v1/models', {
				headers: { Origin: ALLOWED_ORIGIN },
			}),
			env,
		);
		expect(res.status).toBe(200);
		const json = (await res.json()) as { data: Array<{ id: string }> };
		expect(json.data.map((m) => m.id)).toEqual([DEFAULT_MODEL, '@cf/meta/llama-3.2-3b-instruct']);
	});

	it('rejects disallowed models, oversized bodies, and too many messages', async () => {
		const env = makeEnv({ MAX_BODY_BYTES: '256', MAX_MESSAGES: '2' });

		const badModel = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: '@cf/disallowed/model',
					messages: [{ role: 'user', content: 'hi' }],
				}),
			}),
			env,
		);
		expect(badModel.status).toBe(400);

		const tooLarge = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'x'.repeat(400) }],
				}),
			}),
			env,
		);
		expect(tooLarge.status).toBe(413);

		const tooManyMessages = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [
						{ role: 'user', content: '1' },
						{ role: 'assistant', content: '2' },
						{ role: 'user', content: '3' },
					],
				}),
			}),
			env,
		);
		expect(tooManyMessages.status).toBe(413);
	});

	it('clamps max_tokens and normalizes non-streaming Workers AI replies', async () => {
		const run = vi.fn().mockResolvedValue({
			response: 'Normalized reply',
			tool_calls: [{ name: 'get_time', arguments: { tz: 'UTC' } }],
		});
		const env = makeEnv({ AI: { run }, MAX_TOKENS: '256' });

		const res = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
					max_tokens: 99999,
				}),
			}),
			env,
		);

		expect(res.status).toBe(200);
		expect(run).toHaveBeenCalledWith(
			DEFAULT_MODEL,
			expect.objectContaining({ max_tokens: 256, stream: false }),
		);
		const json = (await res.json()) as {
			choices: Array<{
				message: {
					content: string;
					tool_calls: Array<{ function: { name: string; arguments: string } }>;
				};
			}>;
		};
		expect(json.choices[0]?.message.content).toBe('Normalized reply');
		expect(json.choices[0]?.message.tool_calls[0]?.function).toEqual({
			name: 'get_time',
			arguments: '{"tz":"UTC"}',
		});
	});

	it('transforms Workers AI SSE chunks into OpenAI chat.completion.chunk SSE', async () => {
		const encoder = new TextEncoder();
		const upstreamStream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('data: {"response":"Hi "}\n\n'));
				controller.enqueue(encoder.encode('data: {"response":"there"}\n\n'));
				controller.enqueue(encoder.encode('data: [DONE]\n\n'));
				controller.close();
			},
		});
		const env = makeEnv({
			AI: { run: vi.fn().mockResolvedValue(upstreamStream) },
		});

		const res = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
					stream: true,
				}),
			}),
			env,
		);

		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toContain('text/event-stream');
		const text = await res.text();
		expect(text).toContain('"delta":{"content":"Hi "}');
		expect(text).toContain('"delta":{"content":"there"}');
		expect(text).toContain('data: [DONE]');
	});

	it('enforces per-IP rate limiting using a hashed key (never raw IP)', async () => {
		const limit = vi.fn().mockResolvedValue({ success: false });
		const env = makeEnv({ RATE_LIMITER: { limit } });

		const res = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: {
					Origin: ALLOWED_ORIGIN,
					'Content-Type': 'application/json',
					'CF-Connecting-IP': '203.0.113.42',
				},
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
				}),
			}),
			env,
		);

		expect(res.status).toBe(429);
		const passedKey = limit.mock.calls[0]?.[0]?.key as string;
		expect(passedKey).toBeTruthy();
		expect(passedKey).not.toContain('203.0.113.42');
	});

	it('verifies Turnstile tokens, issues HMAC session tokens, and enforces X-Demo-Session', async () => {
		const secret = 'super-secret-signing-key-32-chars-minimum';
		const env = makeEnv({
			TURNSTILE_SECRET_KEY: 'turnstile-secret',
			SESSION_SIGNING_SECRET: secret,
		});

		// Without session header -> 401
		const unauth = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
				}),
			}),
			env,
		);
		expect(unauth.status).toBe(401);

		// Exchange Turnstile token for session token
		const verifyFetch = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify({ success: true }), { status: 200 }),
		);
		const sessionRes = await handleRequest(
			new Request('https://proxy.example/auth/session', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({ turnstileToken: 'valid-turnstile-token' }),
			}),
			env,
			verifyFetch,
		);
		expect(sessionRes.status).toBe(200);
		const { token } = (await sessionRes.json()) as { token: string };
		expect(await verifySessionToken(token, secret)).toBe(true);

		// Expired token fails verification
		const expired = await signSessionToken(secret, 10, 1000);
		expect(await verifySessionToken(expired, secret, 2000)).toBe(false);

		// With valid session header -> 200
		const authed = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: {
					Origin: ALLOWED_ORIGIN,
					'Content-Type': 'application/json',
					'X-Demo-Session': token,
				},
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
				}),
			}),
			env,
		);
		expect(authed.status).toBe(200);
	});

	it('returns 429 daily_quota_exceeded when Workers AI reports quota exhaustion', async () => {
		const env = makeEnv({
			AI: {
				run: vi.fn().mockRejectedValue(new Error('Daily free neuron quota exceeded (3036)')),
			},
		});

		const res = await handleRequest(
			new Request('https://proxy.example/v1/chat/completions', {
				method: 'POST',
				headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: DEFAULT_MODEL,
					messages: [{ role: 'user', content: 'hi' }],
				}),
			}),
			env,
		);

		expect(res.status).toBe(429);
		const json = (await res.json()) as { code: string };
		expect(json.code).toBe('daily_quota_exceeded');
	});
});
