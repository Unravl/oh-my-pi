/**
 * Local-fork IRC support for `./write`: an awaited `agent://…?await=true` send owns its own
 * cancellation so it can still report delivery when the caller's reply wait ends.
 */
import type { InternalUrl } from "../internal-urls/types";

/** The abort signal a write should race: none for an awaited peer send (checked once up front). */
export function writeAbortSignal(
	target: { url: InternalUrl } | undefined,
	signal: AbortSignal | undefined,
): AbortSignal | undefined {
	if (target?.url.protocol !== "agent:" || target.url.searchParams.get("await") !== "true") return signal;
	signal?.throwIfAborted();
	return undefined;
}
