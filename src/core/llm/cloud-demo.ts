export interface CloudDemoModelPreset {
	id: string;
	/** Friendly display label shown in pickers and Easy AI Setup. */
	label: string;
	/** Short summary describing speed / Neuron cost trade-offs. */
	summary: string;
}

/** Default integration ID used when auto-provisioning the Cloud Demo AI backend. */
export const CLOUD_DEMO_INTEGRATION_ID = 'cloud-demo';

/** Default Cloudflare Workers AI model used for Cloud Demo AI fallback. */
export const DEFAULT_CLOUD_DEMO_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

/**
 * Curated list of fast, free-tier-friendly Cloudflare Workers AI models offered by the Cloud Demo
 * proxy. Keep in sync with `ALLOWED_MODELS` in `workers/demo-ai-proxy/wrangler.jsonc`.
 */
export const CLOUD_DEMO_MODEL_PRESETS: readonly CloudDemoModelPreset[] = [
	{
		id: '@cf/meta/llama-3.1-8b-instruct-fast',
		label: 'Llama 3.1 8B Instruct Fast (Cloud)',
		summary: 'Fast cloud-hosted model with strong quality; requires no local download.',
	},
	{
		id: '@cf/meta/llama-3.2-3b-instruct',
		label: 'Llama 3.2 3B Instruct (Cloud)',
		summary: 'Compact cloud-hosted model with lower daily quota usage.',
	},
	{
		id: '@cf/meta/llama-3.2-1b-instruct',
		label: 'Llama 3.2 1B Instruct (Cloud)',
		summary: 'Ultra-lightweight cloud-hosted model for minimal daily quota usage.',
	},
];
