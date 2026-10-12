/**
 * FORK(council) FORK(plan-review): fork role ids and display names. Local-only; `model-roles.ts` keeps
 * thin hooks that list fork roles in the Roles screen and label them (`Reviewer N`, `Plan Reviewer`).
 */

/** Model role the Plan Reviewer subagent runs on; unassigned falls back to `@slow`. */
export const PLAN_REVIEWER_ROLE = "planReviewer";
export const PLAN_REVIEWER_ROLE_NAME = "Plan Reviewer";

/** Fork roles listed in the Roles screen even while unassigned. */
export const FORK_KNOWN_ROLE_IDS: readonly string[] = [PLAN_REVIEWER_ROLE];

/** Display name for fork-known roles: `Plan Reviewer` for `planReviewer`, else {@link councilSlotLabel}. */
export function forkRoleLabel(role: string): string | undefined {
	if (role === PLAN_REVIEWER_ROLE) return PLAN_REVIEWER_ROLE_NAME;
	return councilSlotLabel(role);
}

/**
 * `Reviewer N` for a positional council roster slot id (`council1`…), `undefined` for any other
 * role. The durable role id stays `councilN` (it keys `modelRoles`, `council.members`, and the
 * `@councilN` selector), so this is the one place that turns it into the name every surface shows.
 */
export function councilSlotLabel(role: string): string | undefined {
	const slot = /^council(\d+)$/.exec(role);
	return slot ? `Reviewer ${slot[1]}` : undefined;
}

/**
 * Display name for any Council role: `Reviewer N` for a positional roster slot, `Planner` and
 * `Adjudicator` for the two leads, and a humanized form of any custom id (`judge2` reads as
 * `Judge 2`, `deep_dive` as `Deep Dive`) so it sits beside the leads without looking like a raw
 * setting value.
 *
 * `modelTags` is deliberately not consulted. A manifest snapshots the durable role *id*, never the
 * mutable display name, so a rename must not retroactively relabel a historical run card. The
 * Model Hub is the one surface that layers a configured `modelTags` name on top of this.
 */
export function councilRoleLabel(role: string): string {
	const slot = councilSlotLabel(role);
	if (slot) return slot;
	const words = role
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Za-z])(\d)/g, "$1 $2")
		.replace(/[-_]+/g, " ")
		.split(/\s+/)
		.filter(Boolean)
		.map(word => `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
	// A role of only separators (a salvaged row may hold anything) humanizes to nothing; the raw id
	// is still more useful to the operator than an empty cell.
	return words.length > 0 ? words.join(" ") : role;
}
