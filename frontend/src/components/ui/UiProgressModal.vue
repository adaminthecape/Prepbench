<script setup lang="ts">
import { computed } from 'vue';
import type { AppIconName } from '@/services/icons.js';
import AppIcon from '@/components/common/AppIcon.vue';
import UiModal from '@/components/ui/UiModal.vue';
import UiProgressBar from '@/components/ui/UiProgressBar.vue';

const props = withDefaults(
	defineProps<{
		open: boolean;
		title: string;
		message?: string;
		detail?: string;
		/** Percentage complete (0–100), or null for an indeterminate progress bar. */
		progress?: number | null;
		progressLabel?: string;
		icon?: AppIconName;
		maxWidth?: string;
	}>(),
	{
		message: undefined,
		detail: undefined,
		progress: null,
		progressLabel: undefined,
		icon: undefined,
		maxWidth: '440px',
	},
);

const normalizedProgress = computed(() =>
	props.progress === null || !Number.isFinite(props.progress)
		? null
		: Math.min(100, Math.max(0, Math.round(props.progress))),
);
</script>

<template>
	<UiModal
		:open="open"
		:title="title"
		:max-width="maxWidth"
		:close-on-backdrop="false"
		:loading="true"
	>
		<div class="ui-progress-modal-body" role="status" aria-live="polite" aria-busy="true">
			<div v-if="icon || message || detail" class="ui-progress-modal-header">
				<span v-if="icon" class="ui-progress-modal-icon" aria-hidden="true">
					<AppIcon :name="icon" />
				</span>
				<div class="ui-progress-modal-copy">
					<p v-if="message" class="ui-progress-modal-message">{{ message }}</p>
					<p v-if="detail" class="ui-progress-modal-detail">{{ detail }}</p>
				</div>
			</div>

			<div class="ui-progress-modal-track">
				<div v-if="normalizedProgress !== null" class="ui-progress-modal-percent">
					{{ normalizedProgress }}%
				</div>
				<UiProgressBar :value="normalizedProgress" :label="progressLabel || title" />
			</div>

			<slot />
		</div>
	</UiModal>
</template>

<style scoped>
.ui-progress-modal-body {
	display: flex;
	flex-direction: column;
	gap: var(--space-md);
}

.ui-progress-modal-header {
	display: flex;
	align-items: flex-start;
	gap: var(--space-sm);
}

.ui-progress-modal-icon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: 2rem;
	height: 2rem;
	border-radius: var(--radius-md);
	border: 1px solid var(--accent-border);
	background: var(--accent-bg);
	color: var(--accent);
}

.ui-progress-modal-copy {
	display: flex;
	flex-direction: column;
	gap: var(--space-xs);
	min-width: 0;
	flex: 1;
}

.ui-progress-modal-message {
	margin: 0;
	font-size: 0.92rem;
	font-weight: 500;
	line-height: 1.45;
	color: var(--text-h);
}

.ui-progress-modal-detail {
	margin: 0;
	font-size: 0.82rem;
	line-height: 1.4;
	color: var(--text);
	opacity: 0.85;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.ui-progress-modal-track {
	display: flex;
	flex-direction: column;
	gap: var(--space-xs);
}

.ui-progress-modal-percent {
	align-self: flex-end;
	font-size: 0.8rem;
	font-weight: 600;
	color: var(--text-h);
}
</style>
