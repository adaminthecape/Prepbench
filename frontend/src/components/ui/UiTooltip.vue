<script setup lang="ts">
withDefaults(
	defineProps<{
		text: string;
		position?: 'top' | 'bottom' | 'left' | 'right';
	}>(),
	{
		position: 'top',
	},
);
</script>

<template>
	<span class="ui-tooltip-wrap">
		<slot />
		<span v-if="text" role="tooltip" class="ui-tooltip" :class="`pos-${position}`">
			{{ text }}
		</span>
	</span>
</template>

<style scoped>
.ui-tooltip-wrap {
	position: relative;
	display: inline-flex;
	align-items: center;
}

.ui-tooltip {
	position: absolute;
	z-index: 60;
	display: none;
	padding: var(--space-xs) var(--space-sm);
	border: 1px solid var(--border);
	border-radius: var(--radius-sm);
	background: var(--code-bg);
	color: var(--text-h);
	font-family: var(--sans);
	font-size: 0.75rem;
	line-height: 1.3;
	white-space: nowrap;
	box-shadow: var(--shadow);
	pointer-events: none;
}

.ui-tooltip-wrap:hover .ui-tooltip,
.ui-tooltip-wrap:focus-within .ui-tooltip {
	display: block;
}

.pos-top {
	bottom: calc(100% + 6px);
	left: 50%;
	transform: translateX(-50%);
}

.pos-bottom {
	top: calc(100% + 6px);
	left: 50%;
	transform: translateX(-50%);
}

.pos-left {
	right: calc(100% + 6px);
	top: 50%;
	transform: translateY(-50%);
}

.pos-right {
	left: calc(100% + 6px);
	top: 50%;
	transform: translateY(-50%);
}
</style>
