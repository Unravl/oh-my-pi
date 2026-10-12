/**
 * Fork-local additions to the shared task progress/result shapes, kept out of
 * the upstream `types.ts` via module augmentation.
 */
declare module "@oh-my-pi/pi-tui/tools/task" {
	interface AgentProgress {
		/** FORK(council): true when initial credential resolution substituted the authenticated parent model. */
		authFallbackUsed?: boolean;
	}

	interface SingleResult {
		/** FORK(council): true when initial credential resolution substituted the authenticated parent model. */
		authFallbackUsed?: boolean;
		/**
		 * FORK(council): spend of the live advisor attached to this child, when one was attached. Reported
		 * apart from `usage` because the advisor runs its own model on its own ledger; a caller that
		 * pre-named the advisor model folds this into the same role bucket so the totals stay reconciled.
		 */
		advisorUsage?: { requests: number; tokens: number; cost: number };
		/**
		 * FORK(council): spend of the subagents this child spawned via `task`, including their own advisor
		 * and nested spend. Reported apart from `usage` because each spawn runs its own session; a caller
		 * folds it into this child's bucket so the totals stay reconciled.
		 */
		subagentUsage?: { requests: number; tokens: number; cost: number };
	}
}

export {};
