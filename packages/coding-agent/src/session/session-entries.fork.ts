/**
 * Fork-local `session_init` contract fields, added to the upstream entry shape
 * by module augmentation.
 */
declare module "./session-entries" {
	interface SessionInitEntry {
		/** FORK(council): whether startup credential probing substituted an authenticated fallback model. */
		authFallbackUsed?: boolean;
		/** FORK(council): transcript-only capability retained across parking, failure, cancellation, and reload. */
		inspectOnly?: boolean;
		/** FORK(council): whether model substitution was disabled for this subagent. */
		pinModel?: boolean;
	}
}

export {};
