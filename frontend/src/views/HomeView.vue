<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { InterviewTemplate, Seniority } from '@core/interview/index.js';
import type { ActiveView } from '@/state/navigationState.js';
import {
	clearInterviewError,
	deleteSession,
	loadInterviewData,
	openSession,
	startInterview,
	useInterviewState,
} from '@/state/interviewState.js';
import DeleteButton from '@/components/common/DeleteButton.vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import UiBanner from '@/components/ui/UiBanner.vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiCard from '@/components/ui/UiCard.vue';
import UiHeading from '@/components/ui/UiHeading.vue';
import UiInput from '@/components/ui/UiInput.vue';
import UiModal from '@/components/ui/UiModal.vue';
import UiPageHeader from '@/components/ui/UiPageHeader.vue';
import UiSelect from '@/components/ui/UiSelect.vue';
import UiTextarea from '@/components/ui/UiTextarea.vue';

const props = defineProps<{
	selectedIntegrationId: string | null;
	selectedModel: string;
}>();

const emit = defineEmits<{
	navigate: [view: ActiveView];
}>();

const { state } = useInterviewState();

type TemplateSummary = Pick<
	InterviewTemplate,
	'id' | 'name' | 'role' | 'seniority' | 'questionCount'
>;

const modalOpen = ref(false);
const selectedTemplate = ref<TemplateSummary | null>(null);
const customRole = ref('');
const customSeniority = ref<Seniority>('mid');
const customQuestions = ref('5');
const customJd = ref('');
const customResume = ref('');

const hasModelConfigured = computed(() => Boolean(props.selectedModel?.trim()));

function openSetupModal(template: TemplateSummary): void {
	selectedTemplate.value = template;
	customRole.value = template.role;
	customSeniority.value = template.seniority;
	customQuestions.value = String(template.questionCount);
	customJd.value = '';
	customResume.value = '';
	modalOpen.value = true;
}

async function handleQuickStart(template: TemplateSummary): Promise<void> {
	if (template.id === 'custom-jd') {
		openSetupModal(template);
		return;
	}
	await startInterview({ templateId: template.id });
}

async function handleConfirmCustomStart(): Promise<void> {
	if (!selectedTemplate.value) return;
	const ok = await startInterview({
		templateId: selectedTemplate.value.id,
		role: customRole.value,
		seniority: customSeniority.value,
		targetQuestions: Number(customQuestions.value) || selectedTemplate.value.questionCount,
		jobDescription: customJd.value,
		resumeContext: customResume.value,
	});
	if (ok) {
		modalOpen.value = false;
	}
}

function formatDate(iso: string): string {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString();
}

onMounted(() => {
	void loadInterviewData();
});
</script>

<template>
	<main class="home-view">
		<UiPageHeader
			title="Mock Interviewer"
			subtitle="Local-first, voice-capable interview practice with structured rubric feedback."
		/>

		<UiBanner
			v-if="!hasModelConfigured"
			variant="warning"
			icon="plug"
			title="No AI model selected"
			message="Configure a local WebGPU model or OpenAI-compatible API key in Settings to start an interview."
		>
			<UiButton variant="secondary" size="sm" icon="cog" @click="emit('navigate', 'settings')">
				Open Settings
			</UiButton>
		</UiBanner>

		<UiBanner
			v-if="state.error"
			variant="error"
			:message="state.error"
			dismissible
			@dismiss="clearInterviewError"
		/>

		<section class="section-block">
			<div class="section-head">
				<UiHeading :level="2" subtitle="Choose a preset or tailor one with a job description">
					Interview Templates
				</UiHeading>
				<UiBadge v-if="hasModelConfigured" variant="accent">
					{{ selectedIntegrationId }} · {{ selectedModel }}
				</UiBadge>
			</div>

			<div class="template-grid">
				<UiCard
					v-for="tpl in state.templates"
					:key="tpl.id"
					padding="md"
					class="template-card"
				>
					<div class="template-top">
						<UiBadge variant="accent">{{ tpl.category }}</UiBadge>
						<span class="meta-text">{{ tpl.questionCount }} Qs · ~{{ tpl.durationMinutes }}m</span>
					</div>
					<UiHeading :level="3">{{ tpl.name }}</UiHeading>
					<p class="card-copy">{{ tpl.description }}</p>
					<div class="template-actions">
						<UiButton
							variant="primary"
							size="sm"
							icon="play"
							:disabled="!hasModelConfigured || state.submitting"
							:loading="state.submitting"
							@click="void handleQuickStart(tpl)"
						>
							Start
						</UiButton>
						<UiButton
							variant="secondary"
							size="sm"
							icon="edit"
							:disabled="state.submitting"
							@click="openSetupModal(tpl)"
						>
							Customize
						</UiButton>
					</div>
				</UiCard>
			</div>
		</section>

		<section class="section-block">
			<UiHeading :level="2" subtitle="Your local & synced practice history">
				Recent Sessions
			</UiHeading>

			<UiCard v-if="state.sessions.length === 0" padding="md">
				<p class="card-copy">
					No practice sessions yet. Pick any template above to start your first mock interview.
				</p>
			</UiCard>

			<div v-else class="session-list">
				<UiCard
					v-for="session in state.sessions"
					:key="session.id"
					padding="md"
					class="session-row"
				>
					<div class="session-info">
						<div class="session-title-line">
							<UiHeading :level="4">{{ session.templateName }}</UiHeading>
							<UiBadge :variant="session.status === 'completed' ? 'accent' : 'default'">
								{{
									session.status === 'completed' && session.scorecard
										? `${session.scorecard.overallScore}/100`
										: 'In Progress'
								}}
							</UiBadge>
						</div>
						<p class="meta-text">
							{{ session.role }} ({{ session.seniority }}) ·
							{{ formatDate(session.updatedAt) }} ·
							{{ session.turns.filter((t) => t.role === 'candidate').length }} answers
						</p>
					</div>

					<div class="session-actions">
						<UiButton
							variant="secondary"
							size="sm"
							:icon="session.status === 'completed' ? 'file' : 'play'"
							@click="void openSession(session.id)"
						>
							{{ session.status === 'completed' ? 'Scorecard' : 'Continue' }}
						</UiButton>
						<DeleteButton
							aria-label="Delete session"
							tooltip="Delete session"
							confirm-title="Delete Interview Session"
							:confirm-message="`Delete ${session.templateName} (${session.role})? This action cannot be undone.`"
							confirm-label="Delete"
							@confirm="void deleteSession(session.id)"
						/>
					</div>
				</UiCard>
			</div>
		</section>

		<UiModal
			:open="modalOpen"
			:title="selectedTemplate ? `Customize: ${selectedTemplate.name}` : 'Customize Interview'"
			:loading="state.submitting"
			@close="modalOpen = false"
		>
			<div class="modal-form">
				<UiInput
					v-model="customRole"
					label="Target Role"
					placeholder="e.g. Senior Frontend Engineer"
				/>
				<div class="form-row">
					<UiSelect v-model="customSeniority" label="Seniority">
						<option value="junior">Junior</option>
						<option value="mid">Mid-level</option>
						<option value="senior">Senior</option>
						<option value="staff">Staff / Principal</option>
					</UiSelect>
					<UiSelect v-model="customQuestions" label="Questions">
						<option value="3">3 questions (Quick)</option>
						<option value="5">5 questions (Standard)</option>
						<option value="8">8 questions (Deep Dive)</option>
					</UiSelect>
				</div>
				<UiTextarea
					v-model="customJd"
					label="Job Description (Optional)"
					placeholder="Paste key responsibilities or requirements from a JD to tailor questions..."
					:rows="4"
				/>
				<UiTextarea
					v-model="customResume"
					label="Resume / Project Notes (Optional)"
					placeholder="Briefly paste projects or skills you want to be questioned on..."
					:rows="3"
				/>
			</div>

			<template #footer>
				<UiButton variant="ghost" :disabled="state.submitting" @click="modalOpen = false">
					Cancel
				</UiButton>
				<UiButton
					variant="primary"
					icon="play"
					:disabled="!hasModelConfigured || state.submitting"
					:loading="state.submitting"
					@click="void handleConfirmCustomStart()"
				>
					Begin Interview
				</UiButton>
			</template>
		</UiModal>
	</main>
</template>

<style scoped>
.home-view {
	display: flex;
	flex-direction: column;
	gap: var(--space-lg);
	padding: 0 var(--space-lg) var(--space-lg);
	max-width: 1040px;
	width: 100%;
	margin: 0 auto;
}

.section-block {
	display: flex;
	flex-direction: column;
	gap: var(--space-md);
}

.section-head {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--space-sm);
}

.template-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
	gap: var(--space-md);
}

.template-card {
	display: flex;
	flex-direction: column;
	gap: var(--space-sm);
}

.template-top {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--space-xs);
}

.card-copy {
	margin: 0;
	color: var(--text);
	font-size: 0.92rem;
	line-height: 1.5;
	flex: 1;
}

.meta-text {
	margin: 0;
	color: var(--text);
	opacity: 0.8;
	font-size: 0.82rem;
}

.template-actions {
	display: flex;
	gap: var(--space-sm);
	margin-top: var(--space-xs);
}

.session-list {
	display: flex;
	flex-direction: column;
	gap: var(--space-sm);
}

.session-row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--space-md);
}

.session-info {
	display: flex;
	flex-direction: column;
	gap: 0.25rem;
}

.session-title-line {
	display: flex;
	align-items: center;
	gap: var(--space-sm);
}

.session-actions {
	display: flex;
	align-items: center;
	gap: var(--space-xs);
}

.modal-form {
	display: flex;
	flex-direction: column;
	gap: var(--space-md);
}

.form-row {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: var(--space-md);
}
</style>
