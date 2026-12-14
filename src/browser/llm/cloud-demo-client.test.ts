import { describe, expect, it, vi } from 'vitest';
import { CLOUD_DEMO_MODEL_PRESETS, DEFAULT_CLOUD_DEMO_MODEL } from '../../core/llm/cloud-demo.js';
import type { ChatRequest } from '../../core/llm/openai.js';
import { BrowserCloudDemoLlmClient } from './cloud-demo-client.js';

function makeRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
	return {
		backend: 'cloud-demo',
		baseUrl: '',
		apiKey: '',
		model: DEFAULT_CLOUD_DEMO_MODEL,
		messages: [{ role: 'user', content: 'Hello' }],
		tools: [],
		timeoutMs: 5000,
		...overrides,
	};
}

function makeSseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	});
}

describe('BrowserCloudDemoLlmClient', () => {
	it('lists configured cloud-demo model presets', async () => {
		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev/',
			fetchImpl: vi.fn(),
		});

		const models = await client.listModels({
			backend: 'cloud-demo',
			baseUrl: '',
			apiKey: '',
			timeoutMs: 5000,
		});
		expect(models).toEqual(CLOUD_DEMO_MODEL_PRESETS.map((p) => p.id));
	});

	it('streams SSE deltas and sends optional X-Demo-Session header', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			makeSseResponse([
				'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
				'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n',
				'data: [DONE]\n\n',
			]),
		);

		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev/',
			getSessionToken: async () => 'signed.session.token',
			fetchImpl: fetchMock,
		});

		const deltas: string[] = [];
		const reply = await client.chat(
			makeRequest({
				onContentDelta: (text) => deltas.push(text),
			}),
		);

		expect(reply.content).toBe('Hello world!');
		expect(reply.toolCalls).toEqual([]);
		expect(deltas).toEqual(['Hello ', 'world!']);

		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe('https://demo.example.workers.dev/v1/chat/completions');
		const headers = init?.headers as Record<string, string>;
		expect(headers['X-Demo-Session']).toBe('signed.session.token');
	});

	it('parses non-streaming JSON responses with tool calls', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					choices: [
						{
							message: {
								role: 'assistant',
								content: '',
								tool_calls: [
									{
										id: 'call_abc',
										type: 'function',
										function: {
											name: 'lookup_note',
											arguments: { query: 'system design' },
										},
									},
								],
							},
						},
					],
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			),
		);

		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev',
			fetchImpl: fetchMock,
		});

		const reply = await client.chat(
			makeRequest({
				tools: [
					{
						name: 'lookup_note',
						description: 'Lookup a note',
						parameters: { type: 'object', properties: { query: { type: 'string' } } },
					},
				],
			}),
		);

		expect(reply.toolCalls).toEqual([
			{
				id: 'call_abc',
				name: 'lookup_note',
				arguments: '{"query":"system design"}',
			},
		]);
	});

	it('maps 429 daily_quota_exceeded to a friendly quota error', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					code: 'daily_quota_exceeded',
					error: { code: 'daily_quota_exceeded', message: 'Quota reached' },
				}),
				{ status: 429, headers: { 'Content-Type': 'application/json' } },
			),
		);

		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev',
			fetchImpl: fetchMock,
		});

		await expect(client.chat(makeRequest())).rejects.toThrow(/daily free quota/i);
	});

	it('maps 413 payload too large to a friendly error', async () => {
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify({ code: 'payload_too_large' }), { status: 413 }),
		);

		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev',
			fetchImpl: fetchMock,
		});

		await expect(client.chat(makeRequest())).rejects.toThrow(/too large/i);
	});

	it('invalidates cached session token on HTTP 401', async () => {
		const invalidate = vi.fn();
		const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify({ code: 'invalid_session', message: 'Expired session' }), {
				status: 401,
			}),
		);

		const client = new BrowserCloudDemoLlmClient({
			baseUrl: 'https://demo.example.workers.dev',
			getSessionToken: async () => 'stale-token',
			invalidateSessionToken: invalidate,
			fetchImpl: fetchMock,
		});

		await expect(client.chat(makeRequest())).rejects.toThrow(/Expired session/i);
		expect(invalidate).toHaveBeenCalledTimes(1);
	});
});
