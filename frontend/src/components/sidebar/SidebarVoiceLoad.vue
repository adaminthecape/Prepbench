<script setup lang="ts">
import { computed } from 'vue';
import type { VoiceModelLoadStatus } from '@/services/browserTts.js';
import UiBanner from '@/components/ui/UiBanner.vue';
import UiProgressBar from '@/components/ui/UiProgressBar.vue';

const props = defineProps<{
	status: VoiceModelLoadStatus;
}>();

const title = computed(() => {
	if (props.status.state !== 'loading') return '';
	if (props.status.phase === 'downloading') return 'Downloading voice model';
	if (props.status.phase === 'synthesizing') return 'Synthesizing voice';
	return 'Preparing voice model';
});

const detail = computed(() => {
	if (props.status.state !== 'loading') return '';
	return props.status.file ?? props.status.modelId;
});
</script>

<template>
	<div
		v-if="status.state === 'loading' || status.state === 'error'"
		class="voice-load"
		role="status"
		aria-live="polite"
		aria-label="In-browser voice model status"
	>
		<template v-if="status.state === 'loading'">
			<div class="voice-load-header">
				<span class="voice-load-title">{{ title }}</span>
				<span v-if="status.progress !== null" class="voice-load-value">
					{{ status.progress }}%
				</span>
			</div>
			<p class="voice-load-detail">{{ detail }}</p>
			<UiProgressBar :value="status.progress" label="Voice model load progress" />
		</template>
		<UiBanner
			v-else
			variant="error"
			:message="`Voice model failed to load: ${status.message}`"
		/>
	</div>
</template>

<style scoped>
.voice-load {
	display: flex;
	flex-direction: column;
	gap: var(--space-xs);
	padding-bottom: var(--space-sm);
	margin-bottom: var(--space-xs);
	border-bottom: 1px solid var(--border);
}

.voice-load-header {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	gap: var(--space-sm);
	padding: 0 0.15rem;
}

.voice-load-title {
	font-size: 0.7rem;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.06em;
	color: var(--text);
}

.voice-load-value {
	font-size: 0.8rem;
	font-weight: 600;
	color: var(--text-h);
}

.voice-load-detail {
	margin: 0;
	padding: 0 0.15rem;
	font-size: 0.75rem;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	opacity: 0.75;
}
</style>
