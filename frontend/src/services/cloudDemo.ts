import { DEFAULT_CLOUD_DEMO_MODEL } from '@core/llm/cloud-demo.js';
import { isTauriRuntime } from '@/services/platform.js';

export interface CloudDemoConfig {
	baseUrl: string;
	defaultModel: string;
	turnstileSiteKey: string | null;
}

interface TurnstileApi {
	render(
		container: HTMLElement,
		options: {
			sitekey: string;
			size?: 'invisible' | 'normal' | 'compact';
			execution?: 'render' | 'execute';
			callback: (token: string) => void;
			'error-callback'?: () => void;
			'expired-callback'?: () => void;
		},
	): string;
	execute(widgetId: string): void;
	remove(widgetId: string): void;
}

declare global {
	interface Window {
		turnstile?: TurnstileApi;
	}
}

const TURNSTILE_SCRIPT_URL =
	'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let cachedSession: { token: string; expiresAt: number } | null = null;
let inflightSessionPromise: Promise<string | null> | null = null;
let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

/**
 * Returns the build-time Cloud Demo AI configuration in browser mode, or `null` when running in
 * Tauri desktop/mobile or when `VITE_DEMO_AI_URL` is not configured.
 */
export function getCloudDemoConfig(): CloudDemoConfig | null {
	if (isTauriRuntime()) {
		return null;
	}
	const rawUrl = (import.meta.env.VITE_DEMO_AI_URL as string | undefined)?.trim() ?? '';
	if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
		return null;
	}
	const rawModel = (import.meta.env.VITE_DEMO_AI_MODEL as string | undefined)?.trim() ?? '';
	const rawSiteKey =
		(import.meta.env.VITE_DEMO_AI_TURNSTILE_SITE_KEY as string | undefined)?.trim() ?? '';

	return {
		baseUrl: rawUrl.replace(/\/+$/, ''),
		defaultModel: rawModel || DEFAULT_CLOUD_DEMO_MODEL,
		turnstileSiteKey: rawSiteKey || null,
	};
}

/** Returns true when Cloud Demo AI fallback is configured and available in this runtime. */
export function isCloudDemoAvailable(): boolean {
	return getCloudDemoConfig() !== null;
}

/** Clears any cached Cloud Demo session token (e.g. after HTTP 401). */
export function invalidateCloudDemoSessionToken(): void {
	cachedSession = null;
}

function loadTurnstileScript(): Promise<TurnstileApi> {
	if (typeof window === 'undefined' || typeof document === 'undefined') {
		return Promise.reject(new Error('Turnstile requires a browser document.'));
	}
	if (window.turnstile) {
		return Promise.resolve(window.turnstile);
	}
	if (!turnstileScriptPromise) {
		turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
			const existing = document.querySelector<HTMLScriptElement>(
				`script[src="${TURNSTILE_SCRIPT_URL}"]`,
			);
			if (existing && window.turnstile) {
				resolve(window.turnstile);
				return;
			}
			const script = existing ?? document.createElement('script');
			script.src = TURNSTILE_SCRIPT_URL;
			script.async = true;
			script.defer = true;
			script.onload = () => {
				if (window.turnstile) {
					resolve(window.turnstile);
				} else {
					turnstileScriptPromise = null;
					reject(new Error('Cloudflare Turnstile script loaded without initializing.'));
				}
			};
			script.onerror = () => {
				turnstileScriptPromise = null;
				reject(new Error('Failed to load Cloudflare Turnstile verification script.'));
			};
			if (!existing) {
				document.head.appendChild(script);
			}
		});
	}
	return turnstileScriptPromise;
}

async function requestTurnstileToken(siteKey: string): Promise<string> {
	const turnstile = await loadTurnstileScript();
	const container = document.createElement('div');
	container.style.position = 'fixed';
	container.style.left = '-9999px';
	container.style.top = '-9999px';
	container.setAttribute('aria-hidden', 'true');
	document.body.appendChild(container);

	return await new Promise<string>((resolve, reject) => {
		let settled = false;
		let widgetId: string | null = null;

		const cleanup = () => {
			if (widgetId) {
				try {
					turnstile.remove(widgetId);
				} catch {
					// Ignore teardown errors
				}
			}
			container.remove();
		};

		const timer = window.setTimeout(() => {
			if (!settled) {
				settled = true;
				cleanup();
				reject(new Error('Cloudflare Turnstile verification timed out.'));
			}
		}, 20_000);

		const finish = (err: Error | null, token?: string) => {
			if (settled) {
				return;
			}
			settled = true;
			window.clearTimeout(timer);
			cleanup();
			if (err || !token) {
				reject(err ?? new Error('Cloudflare Turnstile verification failed.'));
			} else {
				resolve(token);
			}
		};

		try {
			widgetId = turnstile.render(container, {
				sitekey: siteKey,
				size: 'invisible',
				execution: 'execute',
				callback: (token) => finish(null, token),
				'error-callback': () => finish(new Error('Cloudflare Turnstile verification failed.')),
				'expired-callback': () => finish(new Error('Cloudflare Turnstile token expired.')),
			});
			turnstile.execute(widgetId);
		} catch (err) {
			finish(err instanceof Error ? err : new Error(String(err)));
		}
	});
}

/**
 * Obtains a short-lived HMAC session token from the proxy's `/auth/session` endpoint when
 * Turnstile is enabled. Returns `null` when Turnstile is not configured.
 */
export async function getCloudDemoSessionToken(): Promise<string | null> {
	const config = getCloudDemoConfig();
	if (!config?.turnstileSiteKey) {
		return null;
	}
	if (cachedSession && Date.now() < cachedSession.expiresAt) {
		return cachedSession.token;
	}
	if (!inflightSessionPromise) {
		inflightSessionPromise = (async () => {
			const turnstileToken = await requestTurnstileToken(config.turnstileSiteKey!);
			const response = await fetch(`${config.baseUrl}/auth/session`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ turnstileToken }),
			});
			if (!response.ok) {
				throw new Error(`Cloud Demo verification failed (HTTP ${response.status}).`);
			}
			const data = (await response.json()) as { token?: string; expiresIn?: number };
			if (!data.token) {
				throw new Error('Cloud Demo verification did not return a session token.');
			}
			const ttlSeconds = Math.max(30, (data.expiresIn ?? 900) - 30);
			cachedSession = {
				token: data.token,
				expiresAt: Date.now() + ttlSeconds * 1000,
			};
			return data.token;
		})().finally(() => {
			inflightSessionPromise = null;
		});
	}
	return inflightSessionPromise;
}
