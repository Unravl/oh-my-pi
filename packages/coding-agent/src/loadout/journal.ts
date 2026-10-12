/**
 * Session-journal predicates of the loadout runtime: the tab's recorded loadout state and the facts
 * the resume rules (plan Step 6) decide on.
 */
import { isRecord, logger } from "@oh-my-pi/pi-utils";
import { buildSessionContext, getRestorableSessionModels } from "../session/session-context";
import type { SessionManager } from "../session/session-manager";
import { LOADOUT_ENTRY_TYPE, type LoadoutState } from "./types";
import { parseLoadoutState } from "./values";

/** A validated `loadout` session entry. */
export type LoadoutJournalEntry =
	| { active: true; name: string; base: LoadoutState; current: LoadoutState }
	| { active: false };

/**
 * The latest `loadout` entry on the current branch, validated. Undefined when the branch has none or
 * the latest one is malformed (logged).
 */
export function latestLoadoutEntry(sm: SessionManager): LoadoutJournalEntry | undefined {
	const branch = sm.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "custom" || entry.customType !== LOADOUT_ENTRY_TYPE) continue;
		const parsed = parseEntryData(entry.data);
		if (typeof parsed === "string") {
			logger.warn("Loadout: ignoring malformed session entry", { entryId: entry.id, reason: parsed });
			return undefined;
		}
		return parsed;
	}
	return undefined;
}

function parseEntryData(data: unknown): LoadoutJournalEntry | string {
	if (!isRecord(data)) return "entry data is not a mapping";
	if (data.v !== 1) return `unsupported entry version ${String(data.v)}`;
	if (data.active === false) return { active: false };
	if (data.active !== true) return "`active` is not a boolean";
	if (typeof data.name !== "string" || data.name.length === 0) return "`name` is missing";
	const base = parseLoadoutState(data.base, { requireDefault: false });
	if (typeof base === "string") return `base: ${base}`;
	const current = parseLoadoutState(data.current, { requireDefault: false });
	if (typeof current === "string") return `current: ${current}`;
	return { active: true, name: data.name, base, current };
}

/** True when the journal gives the session no model to restore (assistant-message inference counts). */
export function noRestorableModel(sm: SessionManager): boolean {
	const models = buildSessionContext(sm.getEntries(), sm.getLeafId()).models;
	return getRestorableSessionModels(models, sm.getLastModelChangeRole()).length === 0;
}

/** True when the current branch holds no message yet. */
export function isPristine(sm: SessionManager): boolean {
	return !sm.getBranch().some(entry => entry.type === "message");
}
