<script setup lang="ts">
import { computed } from 'vue';
import { APP_META } from '@/config/appMeta.js';
import { isTauriRuntime } from '@/services/platform.js';
import type { ActiveView } from '@/state/navigationState.js';
import MarkdownViewer from '@/components/common/MarkdownViewer.vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiCard from '@/components/ui/UiCard.vue';
import UiHeading from '@/components/ui/UiHeading.vue';
import UiPageHeader from '@/components/ui/UiPageHeader.vue';

const props = defineProps<{
	selectedIntegrationId: string | null;
	selectedModel: string;
}>();

const emit = defineEmits<{
	navigate: [view: ActiveView];
}>();

const runtimeLabel = computed(() => (isTauriRuntime() ? 'Tauri Desktop' : 'Web Browser'));

const overviewMarkdown = `### Starter Capabilities

- **Dual Runtime:** Runs natively on desktop via Tauri 2 or 100% client-side in the browser (IndexedDB + WebGPU/WASM).
- **Live Theme Engine:** Customize presets, colours, border radius, typography, and spacing in **Settings → Appearance**.
- **AI Providers & Local Models:** Connect OpenAI-compatible endpoints (API keys stored in the OS keyring on desktop) or run local in-browser models.
- **Speech (STT & TTS):** Built-in Whisper speech-to-text and Kokoro/Web Speech text-to-speech.
`;
</script>

<template>
	<main class="home-view">
		<UiPageHeader
			:title="APP_META.name"
			subtitle="Local-first Tauri + Web starter with customizable UI, AI chat, and speech."
		/>

		<div class="status-grid">
			<UiCard padding="md" class="status-card">
				<div class="card-header">
					<UiHeading :level="3">Runtime Environment</UiHeading>
					<UiBadge variant="accent">{{ runtimeLabel }}</UiBadge>
				</div>
				<p class="card-copy">
					File operations, settings, and AI routing adapt automatically between Tauri and Browser.
				</p>
			</UiCard>

			<UiCard padding="md" class="status-card">
				<div class="card-header">
					<UiHeading :level="3">Active AI Model</UiHeading>
					<UiBadge>{{ selectedIntegrationId ?? 'None' }}</UiBadge>
				</div>
				<p class="card-copy">
					{{ selectedModel || 'No model selected yet. Configure one in Settings.' }}
				</p>
				<div class="card-actions">
					<UiButton variant="primary" size="sm" icon="assistant" @click="emit('navigate', 'chat')">
						Open AI Chat
					</UiButton>
					<UiButton variant="secondary" size="sm" icon="cog" @click="emit('navigate', 'settings')">
						Configure
					</UiButton>
				</div>
			</UiCard>
		</div>

		<UiCard padding="md">
			<MarkdownViewer :content="overviewMarkdown" />
		</UiCard>
	</main>
</template>

<style scoped>
.home-view {
	display: flex;
	flex-direction: column;
	gap: var(--space-lg);
	padding: var(--space-lg);
	max-width: 64rem;
	width: 100%;
	margin: 0 auto;
}

.status-grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
	gap: var(--space-md);
}

.status-card {
	display: flex;
	flex-direction: column;
	gap: var(--space-sm);
}

.card-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--space-sm);
}

.card-copy {
	margin: 0;
	font-size: 0.9rem;
	color: var(--text);
	opacity: 0.85;
}

.card-actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--space-sm);
	margin-top: auto;
	padding-top: var(--space-xs);
}
</style>
