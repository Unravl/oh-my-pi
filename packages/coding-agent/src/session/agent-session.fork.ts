/**
 * Fork-local AgentSession helpers kept out of the upstream class body.
 */

/**
 * FORK(council): session-bound custom-message delivery. Called after the async image
 * normalization in `sendCustomMessage`: returns false (skip delivery) when the active session
 * changed away from `expectedSessionId`. Otherwise every non-`aside` branch delivers (append,
 * queue, steer, or prompt) without further awaits that could observe a switch, so the receipt is
 * confirmed here; a delivery that throws propagates to the caller, which never reads the receipt.
 */
export function bindCustomMessageDelivery(
	currentSessionId: string,
	options:
		| {
				deliverAs?: "steer" | "followUp" | "nextTurn" | "aside";
				expectedSessionId?: string;
				deliveryReceipt?: { delivered: boolean };
		  }
		| undefined,
): boolean {
	if (options?.expectedSessionId && currentSessionId !== options.expectedSessionId) return false;
	if (options?.deliveryReceipt && options.deliverAs !== "aside") options.deliveryReceipt.delivered = true;
	return true;
}
