/**
 * Plan Reviewer settings. Placed after the plan-mode domain by `config/all-settings.fork.ts`.
 */
import { register } from "../config/registry";

export const cfgPlanAutoReview = register({
	id: "plan.autoReview",
	type: "boolean",
	default: false,
	ui: {
		tab: "tasks",
		group: "Modes",
		label: "Auto-Review Plans",
		description: "Run the Plan Reviewer automatically the first time a plan is presented for approval",
		condition: "planModeEnabled",
	},
});
