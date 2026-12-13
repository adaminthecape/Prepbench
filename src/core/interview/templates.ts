import type { InterviewTemplate } from './schemas.js';

export const BUILTIN_INTERVIEW_TEMPLATES: readonly InterviewTemplate[] = [
	{
		id: 'behavioral-star',
		name: 'Behavioral (STAR Method)',
		category: 'Behavioral',
		description:
			'Practice structured stories on ownership, conflict resolution, ambiguity, and technical leadership.',
		role: 'Software Engineer',
		seniority: 'mid',
		questionCount: 5,
		durationMinutes: 25,
		systemInstructions:
			'Conduct a supportive yet probing behavioral interview. Expect concrete Situation, Task, Action, and Result details. Push gently when the candidate speaks in hypotheticals ("we usually...") instead of specific past actions ("I did...").',
		rubric: [
			{
				id: 'star_structure',
				name: 'STAR Structure',
				description: 'Clear Situation, Task, Action, and measurable Result.',
				weight: 1.5,
			},
			{
				id: 'ownership',
				name: 'Ownership & Agency',
				description: 'Clear personal contribution ("I") rather than vague team credit.',
				weight: 1.2,
			},
			{
				id: 'reflection',
				name: 'Self-Awareness & Growth',
				description: 'Honest reflection on tradeoffs, mistakes, and lessons learned.',
				weight: 1.0,
			},
			{
				id: 'clarity',
				name: 'Conciseness & Clarity',
				description: 'Focused storytelling without rambling.',
				weight: 1.0,
			},
		],
		starterQuestions: [
			'Tell me about a time you disagreed with a teammate or tech lead on an engineering decision. How did you handle it?',
			'Describe a project where requirements changed mid-way or were ambiguous. How did you drive clarity?',
			'Tell me about a production bug or mistake you owned. What happened and what did you change afterward?',
		],
		builtIn: true,
	},
	{
		id: 'frontend-fullstack',
		name: 'Frontend & Full-Stack Engineering',
		category: 'Technical',
		description:
			'Covers UI architecture, state management, rendering performance, accessibility, and API contracts.',
		role: 'Full-Stack Engineer',
		seniority: 'mid',
		questionCount: 5,
		durationMinutes: 30,
		systemInstructions:
			'Focus on practical frontend and full-stack engineering tradeoffs: component boundaries, state synchronization, caching, error handling, and performance profiling. Ask one focused follow-up before moving on.',
		rubric: [
			{
				id: 'architecture',
				name: 'UI & State Architecture',
				description: 'Separation of concerns, data flow, and maintainability.',
				weight: 1.5,
			},
			{
				id: 'performance',
				name: 'Performance & Reliability',
				description: 'Awareness of rendering bottlenecks, network latency, and edge cases.',
				weight: 1.2,
			},
			{
				id: 'api_design',
				name: 'API & Data Contracts',
				description: 'Validation, error states, and client-server boundaries.',
				weight: 1.0,
			},
			{
				id: 'communication',
				name: 'Technical Communication',
				description: 'Ability to explain tradeoffs clearly without jargon.',
				weight: 1.0,
			},
		],
		starterQuestions: [
			'How do you decide where state should live in a growing web application (local component state vs. shared store vs. URL/server)?',
			'Walk me through how you would diagnose and fix a sluggish list or dashboard view in a modern SPA.',
			'How do you design an offline-tolerant or optimistic UI flow when network requests can fail or arrive out of order?',
		],
		builtIn: true,
	},
	{
		id: 'backend-system-design',
		name: 'Backend & System Design',
		category: 'System Design',
		description:
			'Verbal architecture deep-dives covering data modeling, scaling bottlenecks, queues, and fault tolerance.',
		role: 'Backend / Systems Engineer',
		seniority: 'senior',
		questionCount: 4,
		durationMinutes: 35,
		systemInstructions:
			'Guide the candidate through requirements clarification, high-level architecture, data schema, and failure modes. Challenge single points of failure, write amplification, and consistency vs. availability tradeoffs.',
		rubric: [
			{
				id: 'requirements',
				name: 'Scoping & Constraints',
				description: 'Clarifies scale, latency, and consistency requirements early.',
				weight: 1.2,
			},
			{
				id: 'data_modeling',
				name: 'Data Modeling & Storage',
				description: 'Sound schema, indexing, and storage engine choices.',
				weight: 1.4,
			},
			{
				id: 'scalability',
				name: 'Scalability & Reliability',
				description: 'Identifies bottlenecks, backpressure, retries, and failure modes.',
				weight: 1.5,
			},
			{
				id: 'tradeoffs',
				name: 'Tradeoff Reasoning',
				description: 'Justifies why one design fits better than alternatives.',
				weight: 1.2,
			},
		],
		starterQuestions: [
			'Design a rate limiter for a multi-tenant public API. What data structures and failure modes would you consider?',
			'How would you architect a reliable background job & webhook delivery system with retries and idempotency?',
		],
		builtIn: true,
	},
	{
		id: 'recruiter-screen',
		name: '30-Minute Recruiter & Hiring Screen',
		category: 'Screening',
		description:
			'Sharpen your "Tell me about yourself", flagship project pitch, and role-motivation answers.',
		role: 'Software Engineer',
		seniority: 'mid',
		questionCount: 4,
		durationMinutes: 20,
		systemInstructions:
			'Act as an experienced technical recruiter or hiring manager doing an initial 20-30 minute screen. Evaluate whether the candidate communicates impact concisely and connects past projects to the target role.',
		rubric: [
			{
				id: 'pitch',
				name: 'Narrative & Pitch',
				description: 'Crisp, engaging career summary tailored to the role.',
				weight: 1.4,
			},
			{
				id: 'impact',
				name: 'Demonstrated Impact',
				description: 'Highlights outcomes, metrics, and user/business value.',
				weight: 1.3,
			},
			{
				id: 'motivation',
				name: 'Motivation & Fit',
				description: 'Authentic, specific reasons for interest in the role.',
				weight: 1.0,
			},
			{
				id: 'conciseness',
				name: 'Pacing & Brevity',
				description: 'Keeps answers under ~2 minutes with clear structure.',
				weight: 1.1,
			},
		],
		starterQuestions: [
			'Walk me through your background—what kind of engineering problems do you enjoy most, and what are you looking for next?',
			'Tell me about one personal or work project you are most proud of. Why did it matter and what was the hardest part?',
		],
		builtIn: true,
	},
	{
		id: 'custom-jd',
		name: 'Custom Job Description Match',
		category: 'Custom',
		description:
			'Paste any job description and optional resume notes to get tailored technical & behavioral questions.',
		role: 'Target Role',
		seniority: 'mid',
		questionCount: 5,
		durationMinutes: 30,
		systemInstructions:
			'Tailor every question directly to the provided Job Description and candidate background. Mix role-specific technical depth with behavioral follow-ups that test the core competencies listed in the JD.',
		rubric: [
			{
				id: 'jd_alignment',
				name: 'Role Alignment',
				description: 'Connects experience directly to the job requirements.',
				weight: 1.5,
			},
			{
				id: 'depth',
				name: 'Domain Depth',
				description: 'Demonstrates credible hands-on knowledge of key stack/skills.',
				weight: 1.4,
			},
			{
				id: 'communication',
				name: 'Clarity & Structure',
				description: 'Well-organized, confident, and specific answers.',
				weight: 1.1,
			},
		],
		starterQuestions: [
			'Based on the role description, walk me through the most relevant project you have built and how your decisions shaped the outcome.',
		],
		builtIn: true,
	},
];

export function getBuiltinTemplate(id: string): InterviewTemplate | undefined {
	return BUILTIN_INTERVIEW_TEMPLATES.find((t) => t.id === id);
}
