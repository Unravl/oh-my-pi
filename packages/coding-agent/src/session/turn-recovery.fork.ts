/**
 * Fork-local turn-recovery host fields, added by module augmentation.
 */
import type { ModelSwitchPolicy } from "./agent-session-types.fork";

declare module "./turn-recovery" {
	interface TurnRecoveryHost {
		/** FORK(council): construction-time policy for automatic model substitution. Defaults to allowed. */
		readonly modelSwitchPolicy?: Readonly<ModelSwitchPolicy>;
	}
}
