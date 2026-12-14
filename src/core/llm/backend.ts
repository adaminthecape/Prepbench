/**
 * Which implementation answers a chat request. `http` calls an OpenAI-compatible endpoint through the
 * host's transport. `in-browser` runs a small model on the device. `cloud-demo` calls a keyless
 * Cloudflare Workers AI proxy configured for web-demo fallback.
 */
export const LLM_BACKENDS = ['http', 'in-browser', 'cloud-demo'] as const;

export type LlmBackend = (typeof LLM_BACKENDS)[number];

export const DEFAULT_LLM_BACKEND: LlmBackend = 'http';

/** Returns true for backends that require neither a user-supplied base URL nor an API key. */
export function isKeylessLlmBackend(backend: LlmBackend | undefined): boolean {
	return backend === 'in-browser' || backend === 'cloud-demo';
}
