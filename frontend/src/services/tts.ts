import {
	BrowserTtsTimeoutError,
	KOKORO_MODEL_ID,
	KOKORO_VOICES,
	synthesizeBrowserSpeech,
	terminateBrowserTtsWorker,
	type BrowserTtsSynthesisResult,
	type TtsLoadProgress,
} from './browserTts.js';
import { resolvePreferredTtsDevice } from './platform.js';

export interface SpeakOptions {
	rate?: number;
	pitch?: number;
	onStart?: () => void;
	onEnd?: () => void;
	onProgress?: (progress: TtsLoadProgress) => void;
	onError?: (message: string) => void;
	onVoiceFallback?: (voiceId: string) => void;
}

export const WEBSPEECH_VOICE_ID = 'webspeech';

// Minimal valid 1-sample silent WAV used to unlock HTMLAudioElement inside a user gesture on mobile
const SILENT_WAV_DATA_URI =
	'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let currentGeneration = 0;
let speakingNow = false;
let kokoroSynthesisInFlight = false;
let sharedAudio: HTMLAudioElement | null = null;
let sharedAudioUnlocked = false;
let sharedAudioUnlocking = false;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let resolveActiveAudio: (() => void) | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;

/** Strips common Markdown syntax so TTS engines speak clean prose. */
export function stripMarkdownForSpeech(text: string): string {
	return text
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/(\*\*|__)(.*?)\1/g, '$2')
		.replace(/(\*|_)(.*?)\1/g, '$2')
		.replace(/^\s*[-*+]\s+/gm, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/**
 * Splits long text into sentence-aligned chunks up to `maxChars` so neural TTS
 * starts playing faster and uses less memory per inference pass.
 */
export function splitTextIntoSpeechChunks(text: string, maxChars = 240): string[] {
	const normalized = text.replace(/\s+/g, ' ').trim();
	if (!normalized) {
		return [];
	}
	if (normalized.length <= maxChars) {
		return [normalized];
	}

	const sentences = normalized.split(/(?<=[.!?])\s+/).filter(Boolean);
	const chunks: string[] = [];

	for (const sentence of sentences) {
		if (sentence.length > maxChars) {
			const words = sentence.split(/\s+/);
			let current = '';
			for (const word of words) {
				if (current && current.length + 1 + word.length > maxChars) {
					chunks.push(current);
					current = word;
				} else {
					current = current ? `${current} ${word}` : word;
				}
			}
			if (current) {
				chunks.push(current);
			}
			continue;
		}

		const last = chunks[chunks.length - 1];
		if (last && last.length + 1 + sentence.length <= maxChars) {
			chunks[chunks.length - 1] = `${last} ${sentence}`;
		} else {
			chunks.push(sentence);
		}
	}

	return chunks;
}

/**
 * Primes a reusable HTMLAudioElement synchronously inside a user gesture so
 * mobile browsers (iOS Safari, Android Chrome/Firefox) allow playback after
 * asynchronous LLM or neural TTS work completes.
 */
export function unlockAudioElement(existing?: HTMLAudioElement | null): HTMLAudioElement | null {
	if (typeof Audio === 'undefined') {
		return null;
	}
	const audio = existing ?? new Audio();
	audio.setAttribute('playsinline', '');
	if (sharedAudioUnlocked && audio === sharedAudio) {
		return audio;
	}
	if (sharedAudioUnlocking && audio === sharedAudio) {
		return audio;
	}
	if (audio === activeAudio) {
		return audio;
	}
	sharedAudioUnlocking = audio === sharedAudio || !existing;
	try {
		audio.muted = true;
		audio.src = SILENT_WAV_DATA_URI;
		const playPromise = audio.play();
		if (playPromise && typeof playPromise.then === 'function') {
			void playPromise
				.then(() => {
					sharedAudioUnlocking = false;
					if (audio === sharedAudio) {
						sharedAudioUnlocked = true;
					}
					// Only reset the element if real playback has not already taken it over
					if (audio !== activeAudio && audio.src === SILENT_WAV_DATA_URI) {
						audio.pause();
						audio.currentTime = 0;
						audio.muted = false;
					}
				})
				.catch(() => {
					sharedAudioUnlocking = false;
					if (audio !== activeAudio && audio.src === SILENT_WAV_DATA_URI) {
						audio.muted = false;
					}
				});
		} else {
			sharedAudioUnlocking = false;
			if (audio === sharedAudio) {
				sharedAudioUnlocked = true;
			}
			audio.pause();
			audio.muted = false;
		}
	} catch {
		sharedAudioUnlocking = false;
		audio.muted = false;
	}
	return audio;
}

/** Unlocks the shared TTS audio element synchronously inside a user interaction. */
export function primeTtsAudioPlayback(): void {
	sharedAudio = unlockAudioElement(sharedAudio);
	if (isTtsSupported()) {
		try {
			window.speechSynthesis.getVoices();
		} catch {
			// Ignore WebView voice enumeration errors
		}
	}
}

function isKokoroSupported(): boolean {
	return typeof Worker !== 'undefined' && typeof Audio !== 'undefined';
}

function cleanupActiveAudio(): void {
	if (activeAudio) {
		activeAudio.onended = null;
		activeAudio.onerror = null;
		try {
			activeAudio.pause();
		} catch {
			// Ignore audio pause errors
		}
		activeAudio = null;
	}
	if (activeAudioUrl) {
		URL.revokeObjectURL(activeAudioUrl);
		activeAudioUrl = null;
	}
	if (resolveActiveAudio) {
		const resolve = resolveActiveAudio;
		resolveActiveAudio = null;
		resolve();
	}
}

/** Returns true when the browser/WebView exposes Web Speech synthesis. */
export function isTtsSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof window.speechSynthesis !== 'undefined' &&
		typeof SpeechSynthesisUtterance !== 'undefined'
	);
}

/** Returns true when either neural Kokoro TTS or Web Speech synthesis is available. */
export function isAnyTtsSupported(): boolean {
	return isKokoroSupported() || isTtsSupported();
}

/** Returns true while a TTS utterance is actively playing. */
export function isSpeaking(): boolean {
	return speakingNow;
}

/** Stops any active or queued TTS playback immediately. */
export function stopSpeaking(): void {
	currentGeneration += 1;
	speakingNow = false;
	activeUtterance = null;
	if (kokoroSynthesisInFlight) {
		kokoroSynthesisInFlight = false;
		terminateBrowserTtsWorker('Speech playback stopped.');
	}
	cleanupActiveAudio();
	if (isTtsSupported()) {
		try {
			if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
				window.speechSynthesis.cancel();
			}
		} catch {
			// Ignore WebView cancel errors
		}
	}
}

function speakWebSpeechChunk(
	chunk: string,
	gen: number,
	options: SpeakOptions,
	delayMs: number,
): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		if (gen !== currentGeneration) {
			resolve(false);
			return;
		}

		let settled = false;
		let safetyTimer: ReturnType<typeof setTimeout> | null = null;
		let startTimer: ReturnType<typeof setTimeout> | null = null;

		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			if (startTimer !== null) {
				clearTimeout(startTimer);
				startTimer = null;
			}
			if (safetyTimer !== null) {
				clearTimeout(safetyTimer);
				safetyTimer = null;
			}
			if (activeUtterance === utterance) {
				activeUtterance = null;
			}
			resolve(ok);
		};

		const utterance = new SpeechSynthesisUtterance(chunk);
		if (options.rate !== undefined) {
			utterance.rate = Math.min(2, Math.max(0.5, options.rate));
		}
		if (options.pitch !== undefined) {
			utterance.pitch = Math.min(2, Math.max(0.5, options.pitch));
		}

		utterance.onend = () => finish(true);
		utterance.onerror = (event) => {
			const errorCode =
				event && typeof event === 'object' && 'error' in event
					? String((event as { error?: unknown }).error ?? '')
					: '';
			if (
				gen === currentGeneration &&
				errorCode &&
				errorCode !== 'canceled' &&
				errorCode !== 'interrupted'
			) {
				options.onError?.(`System Voice playback failed (${errorCode}).`);
			}
			finish(false);
		};

		const begin = () => {
			if (gen !== currentGeneration || settled) {
				finish(false);
				return;
			}
			// Retain reference to prevent Chrome from garbage-collecting active utterances
			activeUtterance = utterance;
			// Safety fallback in case a WebView drops the onend event
			const estimatedMs = Math.max(6000, chunk.length * 110);
			safetyTimer = setTimeout(() => finish(true), estimatedMs);

			try {
				if (window.speechSynthesis.paused) {
					window.speechSynthesis.resume();
				}
				window.speechSynthesis.speak(utterance);
			} catch (err) {
				if (gen === currentGeneration) {
					const msg = err instanceof Error ? err.message : String(err);
					options.onError?.(`System Voice playback failed (${msg}).`);
				}
				finish(false);
			}
		};

		if (delayMs > 0) {
			startTimer = setTimeout(begin, delayMs);
		} else {
			begin();
		}
	});
}

/**
 * Speaks `text` aloud using Web Speech synthesis.
 * Resolves when playback finishes, is cancelled, or if TTS is unavailable.
 */
export async function speakText(text: string, options: SpeakOptions = {}): Promise<void> {
	const cleaned = stripMarkdownForSpeech(text);
	if (!cleaned || !isTtsSupported()) {
		return;
	}

	const wasActive = window.speechSynthesis.speaking || window.speechSynthesis.pending;
	stopSpeaking();
	const gen = ++currentGeneration;
	speakingNow = true;
	options.onStart?.();

	const chunks = splitTextIntoSpeechChunks(cleaned, 240);
	for (let i = 0; i < chunks.length; i += 1) {
		if (gen !== currentGeneration) break;
		// Defer briefly after cancel() to avoid Chromium/WebView2 silently dropping speak()
		const delayMs = i === 0 && wasActive ? 50 : 0;
		const ok = await speakWebSpeechChunk(chunks[i], gen, options, delayMs);
		if (!ok) break;
	}

	if (gen === currentGeneration) {
		speakingNow = false;
		options.onEnd?.();
	}
}

function playWavUrl(
	url: string,
	gen: number,
	options: SpeakOptions,
): Promise<void> {
	return new Promise<void>((resolve) => {
		if (gen !== currentGeneration) {
			URL.revokeObjectURL(url);
			resolve();
			return;
		}

		const audio = sharedAudio ?? new Audio();
		audio.setAttribute('playsinline', '');
		audio.muted = false;
		audio.volume = 1;
		activeAudio = audio;
		activeAudioUrl = url;
		audio.src = url;
		if (options.rate !== undefined) {
			audio.playbackRate = Math.min(2, Math.max(0.5, options.rate));
		}

		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			audio.onended = null;
			audio.onerror = null;
			if (activeAudio === audio) {
				activeAudio = null;
			}
			if (activeAudioUrl === url) {
				URL.revokeObjectURL(url);
				activeAudioUrl = null;
			}
			resolveActiveAudio = null;
			resolve();
		};

		resolveActiveAudio = finish;
		audio.onended = finish;
		audio.onerror = () => {
			if (gen === currentGeneration) {
				options.onError?.('Audio playback failed. Click Listen to retry or switch to System Voice.');
			}
			finish();
		};
		void audio.play().catch((err) => {
			if (gen === currentGeneration) {
				if (err instanceof Error && err.name === 'NotAllowedError') {
					options.onError?.(
						'Audio autoplay was blocked by the browser. Click Listen on the message or switch to System Voice.',
					);
				} else {
					const msg = err instanceof Error ? err.message : String(err);
					options.onError?.(`Audio playback failed (${msg}).`);
				}
			}
			finish();
		});
	});
}

/**
 * Speaks `text` using the specified voice model (Kokoro neural TTS with chunking,
 * next-chunk prefetching, timeout fallback, or Web Speech fallback).
 */
export async function speakWithVoice(
	text: string,
	voiceId: string,
	options: SpeakOptions = {},
): Promise<void> {
	const cleaned = stripMarkdownForSpeech(text);
	if (!cleaned) {
		return;
	}

	const useKokoro =
		voiceId !== WEBSPEECH_VOICE_ID &&
		isKokoroSupported() &&
		KOKORO_VOICES.some((v) => v.id === voiceId);

	if (!useKokoro) {
		await speakText(cleaned, options);
		return;
	}

	stopSpeaking();
	const gen = ++currentGeneration;
	speakingNow = true;
	options.onStart?.();

	// Only attempt audio unlock if not already unlocked inside a prior user gesture
	if (!sharedAudioUnlocked) {
		sharedAudio = unlockAudioElement(sharedAudio);
	}

	const chunks = splitTextIntoSpeechChunks(cleaned, 240);
	let prefetched: Promise<BrowserTtsSynthesisResult | null> | null = null;

	try {
		const device = await resolvePreferredTtsDevice();
		if (gen !== currentGeneration) return;

		for (let i = 0; i < chunks.length; i += 1) {
			if (gen !== currentGeneration) break;

			let result: BrowserTtsSynthesisResult | null = null;
			if (prefetched) {
				result = await prefetched;
				prefetched = null;
			}

			if (gen !== currentGeneration) {
				if (result?.audioUrl) URL.revokeObjectURL(result.audioUrl);
				break;
			}

			if (!result) {
				kokoroSynthesisInFlight = true;
				result = await synthesizeBrowserSpeech(
					KOKORO_MODEL_ID,
					device,
					chunks[i],
					(progress) => {
						if (gen === currentGeneration) {
							options.onProgress?.(progress);
						}
					},
					{
						engine: 'kokoro',
						voice: voiceId,
						speed: options.rate,
					},
				);
				kokoroSynthesisInFlight = false;
			}

			if (gen !== currentGeneration) {
				URL.revokeObjectURL(result.audioUrl);
				break;
			}

			// Prefetch next chunk while current chunk plays
			const nextChunk = chunks[i + 1];
			if (nextChunk) {
				prefetched = synthesizeBrowserSpeech(KOKORO_MODEL_ID, device, nextChunk, undefined, {
					engine: 'kokoro',
					voice: voiceId,
					speed: options.rate,
				})
					.then((res) => {
						if (gen !== currentGeneration) {
							URL.revokeObjectURL(res.audioUrl);
							return null;
						}
						return res;
					})
					.catch(() => null);
			}

			options.onProgress?.({ status: 'playing' });
			await playWavUrl(result.audioUrl, gen, options);
		}

		if (gen === currentGeneration) {
			speakingNow = false;
			options.onEnd?.();
		}
	} catch (err) {
		kokoroSynthesisInFlight = false;
		if (prefetched) {
			void prefetched.then((res) => {
				if (res?.audioUrl) URL.revokeObjectURL(res.audioUrl);
			});
			prefetched = null;
		}
		if (gen === currentGeneration) {
			speakingNow = false;
			options.onEnd?.();
			const isTimeout = err instanceof BrowserTtsTimeoutError;
			const message = err instanceof Error ? err.message : String(err);
			if (isTtsSupported()) {
				options.onVoiceFallback?.(WEBSPEECH_VOICE_ID);
				options.onError?.(
					isTimeout
						? 'Kokoro neural voice was too slow on this device. Switched to System Voice.'
						: `Kokoro playback failed (${message}). Switched to System Voice.`,
				);
				await speakText(cleaned, options);
			} else {
				options.onError?.(`Kokoro playback failed (${message}).`);
			}
		}
	}
}
