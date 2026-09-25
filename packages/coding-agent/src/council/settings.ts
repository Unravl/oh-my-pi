import { register } from "../config/registry";

export interface CouncilMemberSetting {
	role: string;
	enabled: boolean;
	/** Omitted serves every round; a pin above the configured rounds parks the member. */
	round?: 1 | 2;
}

export const DEFAULT_COUNCIL_MEMBERS: CouncilMemberSetting[] = [
	{ role: "council1", enabled: true },
	{ role: "council2", enabled: true },
	{ role: "council3", enabled: true },
	{ role: "council4", enabled: true },
];
export const DEFAULT_COUNCIL_ROUNDS = 1;

export const cfgCouncilMembers = register({ id: "council.members", type: "array", default: DEFAULT_COUNCIL_MEMBERS });

export const cfgCouncilRounds = register({
	id: "council.rounds",
	type: "number",
	default: DEFAULT_COUNCIL_ROUNDS,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Review Rounds",
		description: "Number of independent council review rounds",
		options: [
			{ value: "1", label: "1", description: "One review round" },
			{ value: "2", label: "2", description: "Two review rounds" },
		],
	},
});

export const cfgCouncilAdvisorPlanner = register({
	id: "council.advisor.planner",
	type: "boolean",
	default: false,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Advisor for Planner",
		description: "Attach a live advisor to the council planner, clamped to its read-only tools.",
	},
});

export const cfgCouncilAdvisorReviewers = register({
	id: "council.advisor.reviewers",
	type: "boolean",
	default: false,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Advisor for Reviewers",
		description: "Attach a live advisor to every council reviewer, clamped to each reviewer's tools.",
	},
});

export const cfgCouncilAdvisorAdjudicator = register({
	id: "council.advisor.adjudicator",
	type: "boolean",
	default: false,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Advisor for Adjudicator",
		description: "Attach a live advisor to a delegated adjudicator; Main follows its global advisor setting.",
	},
});

export const cfgCouncilMirrorTranscript = register({
	id: "council.mirrorTranscript",
	type: "boolean",
	default: true,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Mirror Solo Agent Transcript",
		description: "Live-mirror a solo council child's turns into Main's transcript.",
	},
});

export const cfgCouncilTool = register({
	id: "council.tool",
	type: "boolean",
	default: true,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Agent-Callable Council",
		description: "Expose convene so the agent can consult or dispatch the configured council.",
	},
});

export const cfgCouncilAutonomous = register({
	id: "council.autonomous",
	type: "boolean",
	default: false,
	ui: {
		tab: "tasks",
		group: "Council",
		label: "Autonomous Convening",
		description: "Let the agent convene the council without waiting for approval; requires Agent-Callable Council.",
	},
});
