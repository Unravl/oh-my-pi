/**
 * Fork-local persisted `session_init` contract fields (see `session-entries.fork.ts`).
 */
import type { SessionInitEntry } from "./session-entries";
import "./session-entries.fork";

declare module "./session-manager" {
	interface PersistedSessionInit {
		/** FORK(council): whether startup credential probing substituted an authenticated fallback model. */
		authFallbackUsed?: boolean;
		/** FORK(council): transcript-only capability retained across parking, failure, cancellation, and reload. */
		inspectOnly?: boolean;
		/** FORK(council): whether model substitution was disabled for this subagent. */
		pinModel?: boolean;
	}
}

/** Fork contract fields copied from a `session_init` entry into the revival contract. */
export function pickForkSessionInit(entry: SessionInitEntry) {
	return { authFallbackUsed: entry.authFallbackUsed, inspectOnly: entry.inspectOnly, pinModel: entry.pinModel };
}
