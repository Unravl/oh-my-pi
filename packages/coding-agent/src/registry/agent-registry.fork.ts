/**
 * Fork-local registry fields, added to the upstream shapes by module augmentation.
 */
import "../collab/protocol.fork";

declare module "./agent-registry" {
	interface AgentRef {
		/** FORK(council): authoritative transcript-only capability; absent is equivalent to false. */
		inspectOnly?: boolean;
	}

	interface RegisterInput {
		/** FORK(council): authoritative transcript-only capability; absent is equivalent to false. */
		inspectOnly?: boolean;
	}
}
