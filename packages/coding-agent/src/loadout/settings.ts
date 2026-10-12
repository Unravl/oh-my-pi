import { register } from "../config/registry";

/**
 * Blanket subagent-advisor policy. No settings UI: only the loadout runtime writes it, as a runtime
 * override that subagent overlays read through. `inherit` leaves per-agent `task.agentAdvisor` in charge.
 */
export const cfgLoadoutSubagentAdvisors = register({
	id: "loadout.subagentAdvisors",
	type: "enum",
	values: ["inherit", "on", "off"] as const,
	default: "inherit",
});
