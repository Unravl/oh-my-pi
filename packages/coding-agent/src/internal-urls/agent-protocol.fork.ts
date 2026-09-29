/**
 * Local-fork `agent://<id>` write options for `./agent-protocol`: `?replyTo=<message-id>` links a
 * reply and `?await=true` waits for the peer's answer. Bare `agent://<id>` keeps the upstream
 * fire-and-forget behavior.
 */
import type { InternalUrl } from "./types";

export function parseAgentMessageOptions(url: InternalUrl): { replyTo?: string; await: boolean } {
	for (const key of url.searchParams.keys()) {
		if (key !== "replyTo" && key !== "await") throw new Error(`Unknown agent:// message option: ${key}`);
	}
	const awaitRaw = url.searchParams.get("await");
	if (awaitRaw !== null && awaitRaw !== "true" && awaitRaw !== "false")
		throw new Error('agent:// await must be "true" or "false".');
	const replyTo = url.searchParams.get("replyTo");
	if (replyTo === "") throw new Error("agent:// replyTo must be non-empty.");
	return { replyTo: replyTo ?? undefined, await: awaitRaw === "true" };
}
