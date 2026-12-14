import { AppConfigStore, type AppConfig } from '../core/config/app-config.js';
import {
	CLOUD_DEMO_INTEGRATION_ID,
	DEFAULT_CLOUD_DEMO_MODEL,
} from '../core/llm/cloud-demo.js';
import { LOCAL_MODEL_PRESETS } from '../core/llm/local/client.js';
import { ModelLoadTracker } from '../core/llm/local/model-load.js';
import { RoutingLlmClient, type LlmClientsByBackend } from '../core/llm/router.js';
import { AppService } from '../core/service/app-service.js';
import { BrowserCredentialStore } from './env/credentials.js';
import { IndexedDbFileSystem } from './fs/file-system.js';
import { IndexedDbFolderInspector } from './fs/folders.js';
import { IndexedDbSettingsStore } from './fs/settings.js';
import {
	createCloudDemoLlmClient,
	createInBrowserLlmClient,
	type CloudDemoClientOptions,
} from './llm/index.js';
import { BrowserSttClient } from './speech/client.js';

export interface BrowserApp {
	service: AppService;
	/** Download and load status of the in-browser model, for the sidebar. */
	modelLoad: ModelLoadTracker;
	speech: undefined;
}

export interface BrowserAppOptions {
	/** Optional Cloudflare Workers AI demo proxy configuration (browser demo fallback). */
	cloudDemo?: (CloudDemoClientOptions & { defaultModel?: string }) | null;
}

export interface EnsureBrowserIntegrationOptions {
	cloudDemoEnabled?: boolean;
	cloudDemoDefaultModel?: string;
}

/** Root IndexedDB key prefix for browser storage. Customize per app. */
const BROWSER_APP_ROOT = 'prepbench';
const DEFAULT_BROWSER_INTEGRATION_ID = 'in-browser';

/**
 * Ensures browser mode always has an `'in-browser'` AI integration configured, and optionally
 * auto-provisions the `'cloud-demo'` integration when configured. Keeps `'in-browser'` selected
 * by default unless `'cloud-demo'` is already selected and enabled.
 */
export async function ensureDefaultBrowserIntegration(
	config: AppConfigStore,
	options: EnsureBrowserIntegrationOptions = {},
): Promise<AppConfig> {
	const hasSaved = await config.hasSaved();
	const current = await config.get();
	const cloudDemoEnabled = Boolean(options.cloudDemoEnabled);

	const existingInBrowser = Object.entries(current.integrations).find(
		([, item]) => item.backend === 'in-browser',
	);
	const existingCloudDemo = Object.entries(current.integrations).find(
		([, item]) => item.backend === 'cloud-demo',
	);

	const selected = current.selected_integration
		? current.integrations[current.selected_integration]
		: undefined;
	const selectedIsValid =
		selected?.backend === 'in-browser' ||
		(cloudDemoEnabled && selected?.backend === 'cloud-demo');

	const needsInBrowser = !existingInBrowser;
	const needsCloudDemo = cloudDemoEnabled && !existingCloudDemo;

	if (!needsInBrowser && !needsCloudDemo && selectedIsValid) {
		return current;
	}

	const defaultLocalModel =
		LOCAL_MODEL_PRESETS[0]?.id ?? 'HuggingFaceTB/SmolLM2-135M-Instruct';
	const defaultCloudModel = options.cloudDemoDefaultModel?.trim() || DEFAULT_CLOUD_DEMO_MODEL;
	const inBrowserId = existingInBrowser?.[0] ?? DEFAULT_BROWSER_INTEGRATION_ID;
	const baseIntegrations = hasSaved ? { ...current.integrations } : {};

	if (needsInBrowser) {
		baseIntegrations[inBrowserId] = {
			backend: 'in-browser' as const,
			base_url: '',
			api_key_ref: '',
			model: defaultLocalModel,
		};
	}

	if (needsCloudDemo) {
		let cloudId = CLOUD_DEMO_INTEGRATION_ID;
		if (baseIntegrations[cloudId]) {
			let suffix = 2;
			while (baseIntegrations[`${CLOUD_DEMO_INTEGRATION_ID}-${suffix}`]) {
				suffix += 1;
			}
			cloudId = `${CLOUD_DEMO_INTEGRATION_ID}-${suffix}`;
		}
		baseIntegrations[cloudId] = {
			backend: 'cloud-demo' as const,
			base_url: '',
			api_key_ref: '',
			model: defaultCloudModel,
		};
	}

	const nextSelected = selectedIsValid ? current.selected_integration : inBrowserId;

	const nextConfig: AppConfig = {
		...current,
		integrations: baseIntegrations,
		selected_integration: nextSelected,
	};
	await config.save(nextConfig);
	return nextConfig;
}

export async function createBrowserApp(options: BrowserAppOptions = {}): Promise<BrowserApp> {
	if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
		void navigator.storage.persist().catch(() => {});
	}

	const fs = new IndexedDbFileSystem(BROWSER_APP_ROOT);
	const folderInspector = new IndexedDbFolderInspector();
	const credentials = new BrowserCredentialStore();
	const settings = new IndexedDbSettingsStore(fs);
	const config = new AppConfigStore(settings, credentials);
	const modelLoad = new ModelLoadTracker();

	const cloudDemo = options.cloudDemo?.baseUrl?.trim() ? options.cloudDemo : null;
	const clients: LlmClientsByBackend = {
		'in-browser': createInBrowserLlmClient(modelLoad),
	};
	if (cloudDemo) {
		clients['cloud-demo'] = createCloudDemoLlmClient(cloudDemo);
	}

	const service = new AppService({
		config,
		credentials,
		fs,
		folderInspector,
		llm: new RoutingLlmClient(clients),
		stt: new BrowserSttClient(modelLoad),
	});

	await ensureDefaultBrowserIntegration(config, {
		cloudDemoEnabled: Boolean(cloudDemo),
		cloudDemoDefaultModel: cloudDemo?.defaultModel,
	});

	return {
		service,
		modelLoad,
		speech: undefined,
	};
}
