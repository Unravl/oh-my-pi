/**
 * Fork-local collab wire fields, added to the upstream wire shapes by module augmentation.
 */
declare module "@oh-my-pi/pi-wire" {
	interface AgentSnapshot {
		/** FORK(council): transcript-only agent; guests must never offer control of it. */
		inspectOnly?: boolean;
	}
}

export {};
