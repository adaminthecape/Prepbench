import { afterEach, describe, expect, it, vi } from 'vitest';

function stubNavigator(props: Record<string, unknown>): void {
	vi.stubGlobal('navigator', props);
}

describe('platform TTS capability detection', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it('treats mobile Android Chrome with navigator.gpu as constrained and forces WASM', async () => {
		stubNavigator({
			userAgent:
				'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
			hardwareConcurrency: 8,
			deviceMemory: 8,
			gpu: { requestAdapter: vi.fn().mockResolvedValue({ name: 'Adreno' }) },
		});

		const platform = await import('../frontend/src/services/platform.js');
		expect(platform.isMobileDevice()).toBe(true);
		expect(platform.isConstrainedDevice()).toBe(true);
		expect(platform.shouldDefaultToKokoro()).toBe(false);
		await expect(platform.resolvePreferredTtsDevice()).resolves.toBe('wasm');
	});

	it('defaults to Web Speech on desktop Firefox without WebGPU', async () => {
		stubNavigator({
			userAgent:
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
			hardwareConcurrency: 12,
			deviceMemory: 16,
		});

		const platform = await import('../frontend/src/services/platform.js');
		expect(platform.isMobileDevice()).toBe(false);
		expect(platform.hasWebGpuSupport()).toBe(false);
		expect(platform.shouldDefaultToKokoro()).toBe(false);
		await expect(platform.resolvePreferredTtsDevice()).resolves.toBe('wasm');
	});

	it('allows Kokoro WebGPU default on desktop with a real GPU adapter', async () => {
		const requestAdapter = vi.fn().mockResolvedValue({ name: 'Desktop GPU' });
		stubNavigator({
			userAgent:
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
			hardwareConcurrency: 16,
			deviceMemory: 16,
			gpu: { requestAdapter },
		});

		const platform = await import('../frontend/src/services/platform.js');
		expect(platform.isMobileDevice()).toBe(false);
		expect(platform.isConstrainedDevice()).toBe(false);
		expect(platform.shouldDefaultToKokoro()).toBe(true);
		await expect(platform.resolvePreferredTtsDevice()).resolves.toBe('webgpu');
		expect(requestAdapter).toHaveBeenCalledTimes(1);
	});

	it('falls back to WASM on desktop when navigator.gpu.requestAdapter returns null', async () => {
		stubNavigator({
			userAgent:
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
			hardwareConcurrency: 8,
			deviceMemory: 8,
			gpu: { requestAdapter: vi.fn().mockResolvedValue(null) },
		});

		const platform = await import('../frontend/src/services/platform.js');
		await expect(platform.resolvePreferredTtsDevice()).resolves.toBe('wasm');
	});
});

describe('browserTts timeout and worker termination', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it('terminates a stalled worker and throws BrowserTtsTimeoutError on synthesis timeout', async () => {
		vi.useFakeTimers();
		const terminate = vi.fn();
		const listeners = new Map<string, Array<(event: unknown) => void>>();

		class MockWorker {
			postMessage(msg: { id: number; type: string }): void {
				if (msg.type === 'synthesize') {
					queueMicrotask(() => {
						const msgListeners = listeners.get('message') ?? [];
						for (const fn of msgListeners) {
							fn({
								data: {
									id: msg.id,
									type: 'progress',
									progress: { status: 'synthesizing' },
								},
							});
						}
					});
				}
			}
			addEventListener(type: string, fn: (event: unknown) => void): void {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			}
			terminate = terminate;
		}

		vi.stubGlobal('Worker', MockWorker);

		const browserTts = await import('../frontend/src/services/browserTts.js');
		const promise = browserTts.synthesizeBrowserSpeech(
			browserTts.KOKORO_MODEL_ID,
			'wasm',
			'Hello world.',
			undefined,
			{
				engine: 'kokoro',
				synthesisTimeoutMs: 500,
				loadStallTimeoutMs: 5000,
			},
		);

		const expectation = expect(promise).rejects.toBeInstanceOf(
			browserTts.BrowserTtsTimeoutError,
		);
		await vi.advanceTimersByTimeAsync(600);
		await expectation;
		expect(terminate).toHaveBeenCalledTimes(1);
	});
});

describe('splitTextIntoSpeechChunks', () => {
	it('splits long multi-sentence paragraphs into bounded chunks', async () => {
		const { splitTextIntoSpeechChunks } = await import(
			'../frontend/src/services/tts.js'
		);
		const text =
			'First sentence is reasonably short. Second sentence adds more context to the interviewer question. Third sentence pushes the paragraph well past the target chunk size so that neural TTS synthesizes faster on slower laptops.';

		const chunks = splitTextIntoSpeechChunks(text, 100);
		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) {
			expect(chunk.length).toBeLessThanOrEqual(100);
		}
		expect(chunks.join(' ')).toBe(text);
	});
});

describe('TTS playback reliability', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.resetModules();
	});

	it('does not pause or mute real playback when unlockAudioElement resolves late', async () => {
		let resolveUnlockPlay = () => {};
		const pause = vi.fn();

		class FakeAudio {
			src = '';
			muted = false;
			volume = 1;
			currentTime = 0;
			setAttribute = vi.fn();
			pause = pause;
			play = vi.fn(
				() =>
					new Promise<void>((resolve) => {
						resolveUnlockPlay = resolve;
					}),
			);
		}

		vi.stubGlobal('Audio', FakeAudio);
		const tts = await import('../frontend/src/services/tts.js');

		const audio = tts.unlockAudioElement() as unknown as FakeAudio;
		expect(audio.muted).toBe(true);

		// Simulate real playback taking over before the silent unlock resolves
		audio.src = 'blob:real-audio';
		audio.muted = false;
		resolveUnlockPlay();
		await Promise.resolve();

		expect(pause).not.toHaveBeenCalled();
		expect(audio.muted).toBe(false);
	});

	it('strips Markdown syntax before speaking', async () => {
		const { stripMarkdownForSpeech } = await import('../frontend/src/services/tts.js');
		const input = '## Great answer!\n\nCan you explain **caching** with `Redis` and [CDN](https://example.com)?';
		expect(stripMarkdownForSpeech(input)).toBe(
			'Great answer! Can you explain caching with Redis and CDN?',
		);
	});

	it('defers Web Speech speak() after cancel() to avoid Chromium silent drops', async () => {
		vi.useFakeTimers();
		const cancel = vi.fn();
		const speak = vi.fn((u: { onend?: () => void }) => {
			queueMicrotask(() => u.onend?.());
		});

		class FakeUtterance {
			text: string;
			rate = 1;
			pitch = 1;
			onend?: () => void;
			onerror?: (e: unknown) => void;
			constructor(text: string) {
				this.text = text;
			}
		}

		vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
		vi.stubGlobal('window', {
			speechSynthesis: {
				speaking: true,
				pending: false,
				paused: false,
				cancel,
				speak,
				resume: vi.fn(),
				getVoices: vi.fn(() => []),
			},
		});

		const tts = await import('../frontend/src/services/tts.js');
		const promise = tts.speakText('Hello candidate.');

		expect(cancel).toHaveBeenCalledTimes(1);
		// Should not call speak() synchronously on the same tick as cancel()
		expect(speak).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(60);
		await promise;
		expect(speak).toHaveBeenCalledTimes(1);
	});
});
