/**
 * Local-fork awaited IRC sends for `./messaging`: `agent://<id>?await=true` installs a reply
 * waiter before delivery, then reports the peer's reply, its stop without replying, or a
 * timeout bounded by `irc.timeoutMs`.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { IrcMessage } from "@oh-my-pi/pi-tui/tools/irc";
import type { CoordinationDetails } from "@oh-my-pi/pi-tui/tools/wait";
import { formatDuration } from "@oh-my-pi/pi-utils";
import type { Settings } from "../config/settings";
import type { AgentRegistry } from "../registry/agent-registry";
import type { IrcBus } from "./bus";
import { IrcAwaitTargetStopped } from "./bus.fork";
import { cfgIrcTimeoutMs } from "./settings";

const DEFAULT_IRC_TIMEOUT_MS = 120_000;

function normalizeIrcTimeoutMs(value: number): number {
	if (value === 0) return 0;
	if (!Number.isFinite(value) || value < 0) return DEFAULT_IRC_TIMEOUT_MS;
	return Math.max(1, Math.trunc(value));
}

export interface AwaitedSend {
	bus: IrcBus;
	registry: AgentRegistry;
	senderId: string;
	settings: Settings | undefined;
	/** Trimmed recipient id (`all` is rejected). */
	to: string;
	message: string;
	replyTo: string | undefined;
}

/** Send one direct message and wait for that peer's reply (validation already done by `executeSend`). */
export async function executeAwaitedSend(
	send: AwaitedSend,
	isBroadcast: boolean,
	signal: AbortSignal | undefined,
): Promise<AgentToolResult<CoordinationDetails>> {
	const { bus, registry, senderId, to } = send;
	if (isBroadcast) {
		return {
			content: [{ type: "text", text: "`await` is invalid with agent://all." }],
			details: { op: "send", from: senderId, to },
			isError: true,
		};
	}
	// Install the waiter before delivery; an idle recipient can answer on wake.
	const timeoutMs = normalizeIrcTimeoutMs(send.settings ? cfgIrcTimeoutMs.get(send.settings) : DEFAULT_IRC_TIMEOUT_MS);
	const replyAbort = new AbortController();
	const waitCancelled = new Error("IRC await cancelled");
	const waiting = bus
		.wait(senderId, { from: to }, timeoutMs, replyAbort.signal, {
			drainPending: false,
			awaitTarget: { registry, target: to },
		})
		.then(
			waited => ({ waited, error: null as Error | null }),
			error => ({
				waited: null,
				error: error === waitCancelled ? null : error instanceof Error ? error : new Error(String(error)),
			}),
		);
	let removeAbort: (() => void) | undefined;
	if (signal) {
		const onAbort = () =>
			replyAbort.abort(signal.reason instanceof Error ? signal.reason : new Error("IRC wait aborted"));
		if (signal.aborted) onAbort();
		else {
			signal.addEventListener("abort", onAbort, { once: true });
			removeAbort = () => signal.removeEventListener("abort", onAbort);
		}
	}
	try {
		const receipt = await bus.send(
			{ from: senderId, to, body: send.message, replyTo: send.replyTo },
			{ suppressRelay: false, expectsReply: true },
		);
		// Mirrors `executeSend`'s single-recipient receipt text.
		const recipient = registry.get(to);
		const unavailable = !recipient || recipient.status === "aborted" || !recipient.session;
		let text =
			receipt.outcome === "failed"
				? `Failed: ${to} ${unavailable ? "is not running" : "could not receive the message"}. ${receipt.error ?? ""}`.trimEnd()
				: receipt.outcome === "revived"
					? `Queued for ${to} (was parked; revived).`
					: `Delivered to ${to}.`;
		let waited: IrcMessage | null = null;
		if (receipt.outcome === "failed") {
			replyAbort.abort(waitCancelled);
			await waiting;
		} else {
			const reply = await waiting;
			if (reply.error instanceof IrcAwaitTargetStopped) {
				text += `\n${to} stopped without replying. Read history://${to} for a later answer.`;
			} else if (reply.error && signal?.aborted) {
				text += "\nSend delivered, but reply wait was interrupted. Check the next message or wait again.";
			} else if (reply.error) {
				throw reply.error;
			} else if (reply.waited) {
				waited = reply.waited;
				text += `\nReply from ${waited.from}:\n${waited.body}`;
			} else {
				text += `\nNo reply from ${to} within ${formatDuration(timeoutMs)}. Check the next message or wait again.`;
			}
		}
		return {
			content: [{ type: "text", text }],
			details: { op: "send", from: senderId, to, receipts: [receipt], waited },
			isError: receipt.outcome === "failed",
		};
	} finally {
		replyAbort.abort(waitCancelled);
		removeAbort?.();
	}
}
