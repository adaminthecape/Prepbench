<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { ChatMessage } from '@core/llm/openai.js';
import ChatPanel from '@/components/chat/ChatPanel.vue';
import UiPageHeader from '@/components/ui/UiPageHeader.vue';
import { getAppService } from '@/services/tauriApp.js';
import { createChatController } from '@/state/chatState.js';
import type { ChatTurn } from '@/types/chat.js';

const turns = ref<ChatTurn[]>([]);

const chat = createChatController({
	loadHistory: async () => turns.value,
	sendMessage: async (message, callbacks) => {
		const service = await getAppService();
		const history: ChatMessage[] = turns.value.map((t) => ({
			role: t.role,
			content: t.text,
		}));
		history.push({ role: 'user', content: message });

		const result = await service.chat(history, {
			onContentDelta: callbacks.onDelta,
		});

		const toolEvents = result.toolEvents.map((e) => ({
			name: e.name,
			ok: e.ok,
			detail: e.summary ?? (e.ok ? 'ok' : 'error'),
		}));
		const now = new Date().toISOString();
		turns.value.push(
			{ role: 'user', text: message, created_at: now },
			{
				role: 'assistant',
				text: result.reply,
				tools: toolEvents,
				created_at: now,
			},
		);

		return {
			reply: result.reply,
			reasoning: result.reasoning ?? undefined,
			toolEvents,
			toolErrors: result.toolErrors,
		};
	},
	clearHistory: async () => {
		turns.value = [];
	},
});

onMounted(() => {
	void chat.load();
});
</script>

<template>
	<main class="chat-view">
		<UiPageHeader
			icon="assistant"
			title="AI Chat"
			subtitle="Chat with your selected AI provider or local in-browser model."
		/>
		<div class="chat-container">
			<ChatPanel
				:messages="chat.messages.value"
				:loading="chat.loading.value"
				:sending="chat.sending.value"
				:clearing="chat.clearing.value"
				:error="chat.error.value"
				:show-header="true"
				title="Conversation"
				placeholder="Ask anything..."
				empty-text="Start a conversation with your configured AI model."
				voice
				fill-height
				@send="(text) => void chat.send(text)"
				@clear="() => void chat.clear()"
			/>
		</div>
	</main>
</template>

<style scoped>
.chat-view {
	display: flex;
	flex-direction: column;
	gap: var(--space-md);
	padding: var(--space-lg);
	max-width: 64rem;
	width: 100%;
	height: 100%;
	margin: 0 auto;
	min-height: 0;
}

.chat-container {
	flex: 1 1 auto;
	min-height: 0;
	display: flex;
	flex-direction: column;
}
</style>
