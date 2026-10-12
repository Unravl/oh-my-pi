import { PLAN_REVIEWER_ROLE } from "../config/model-roles.fork";
import type { SettingValueOf } from "../config/registry";
import type { CouncilMemberSetting } from "../council/settings";
import type { cfgDefaultThinkingLevel } from "../session/settings";

/** `customType` of the session entries recording a tab's loadout state. */
export const LOADOUT_ENTRY_TYPE = "loadout";
/** Footer status key of the active-loadout indicator. */
export const LOADOUT_STATUS_KEY = "loadout";
/** Global loadout definitions file, under the agent dir. */
export const LOADOUT_FILE_NAME = "loadouts.yml";
/** Model-role rows every loadout sets, in presentation order (council roles follow the roster). */
export const LOADOUT_ROLE_ROWS = ["default", "smol", PLAN_REVIEWER_ROLE, "plan", "task"] as const;
export const LOADOUT_ADVISOR_ROLE = "advisor";
export const LOADOUT_NAME_PATTERN = /^[a-zA-Z][\w-]*$/;
/** Names `/loadout` treats as subcommands; test with `Object.hasOwn(LOADOUT_RESERVED_NAMES, name)`. */
export const LOADOUT_RESERVED_NAMES: Readonly<Record<string, true>> = {
	list: true,
	new: true,
	edit: true,
	delete: true,
	save: true,
	default: true,
	off: true,
};
/**
 * Configured fallbacks of unassigned roles. Mirrors ROLE_CONFIGURED_FALLBACK (model-resolver.ts, not
 * exported) and the plan reviewer's "@slow" (plan-review/controller.ts FALLBACK_SELECTOR).
 */
export const UNASSIGNED_ROLE_FALLBACKS: Readonly<Record<string, string>> = {
	advisor: "slow",
	[PLAN_REVIEWER_ROLE]: "slow",
	memory: "tiny",
	tiny: "smol",
};

export interface LoadoutValues {
	/** role id → selector (`provider/id[:level]`, `@alias`, or comma list) or null = explicitly unassigned. */
	models: Record<string, string | null>;
	/** Council roster; the `round` key is omitted when undefined. */
	councilMembers: CouncilMemberSetting[];
	councilRounds: 1 | 2;
	councilAdvisor: { reviewers: boolean; adjudicator: boolean };
	advisor: boolean;
	subagentAdvisors: boolean;
	/** -1 = Default (percentage-based), else integer ≥ 1. */
	compactionTokenLimit: number;
}

/** Session-only pins captured at activation; never stored in loadouts.yml. */
export interface LoadoutPins {
	roles: Record<string, string | null>;
	defaultThinkingLevel: SettingValueOf<typeof cfgDefaultThinkingLevel>;
}

export interface LoadoutState {
	values: LoadoutValues;
	pins: LoadoutPins;
}

/**
 * Data of a `loadout` session entry. `base` is the state at activation (or the last `/loadout save`);
 * `current` the effective state including session-only edits. Modified ⇔ `base` ≠ `current`.
 */
export interface LoadoutEntryData {
	v: 1;
	active: boolean;
	name?: string;
	base?: LoadoutState;
	current?: LoadoutState;
}
