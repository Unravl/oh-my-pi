import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import type { IrcMessage } from "@oh-my-pi/pi-tui/tools/irc";
import type { CoordinationDetails } from "@oh-my-pi/pi-tui/tools/wait";
import type { Settings } from "../config/settings";
import { IrcAwaitTargetStopped, IrcBus } from "./bus";
import { type AgentRegistry, MAIN_AGENT_ID } from "../registry/agent-registry";
import { ensurePersistedRoster } from "../registry/persisted-agents";
import { canSpawnAtDepth } from "../task/types";
import { formatDuration } from "@oh-my-pi/pi-utils";

import { cfgTaskMaxRecursionDepth } from "../task/settings";
import { cfgIrcTimeoutMs } from "./settings";

function coordinationErrorResult(text: string, details: CoordinationDetails): AgentToolResult<CoordinationDetails> {
	return { content: [{ type: "text", text }], details, isError: true };
}

/** Messaging is available to subagents and to top-level sessions able to spawn peers. */
export function isIrcEnabled(settings: Settings, taskDepth: number): boolean {
	if (taskDepth > 0) return true;
	const maxDepth = cfgTaskMaxRecursionDepth.get(settings);
	return canSpawnAtDepth(maxDepth, taskDepth);
}

export function formatIncoming(msg: IrcMessage): string {
	const replyTag = msg.replyTo ? ` (reply to ${msg.replyTo})` : "";
	return `[${msg.id}] ${msg.from}${replyTag}: ${msg.body}`;
}

/** Session-buffered inbox drain used before parking a bus waiter. */
export function drainPendingInbox(registry: AgentRegistry, senderId: string, from?: string): IrcMessage | undefined {
	const session = registry.get(senderId)?.session;
	return typeof session?.drainPendingIrcInboxMessages === "function"
		? session.drainPendingIrcInboxMessages(senderId, { from, limit: 1 })[0]
		: undefined;
}

/** `wait` result carrying a consumed message. */
export function messageResult(senderId: string, waited: IrcMessage): AgentToolResult<CoordinationDetails> {
	return {
		content: [{ type: "text", text: formatIncoming(waited) }],
		details: { op: "wait", from: senderId, waited },
	};
}
const DEFAULT_IRC_TIMEOUT_MS = 120_000;

function normalizeIrcTimeoutMs(value: number): number {
	if (value === 0) return 0;
	if (!Number.isFinite(value) || value < 0) return DEFAULT_IRC_TIMEOUT_MS;
	return Math.max(1, Math.trunc(value));
}

/** Send a direct message or broadcast; optionally wait for one peer's reply. */
export async function executeSend(
	deps: { registry: AgentRegistry; senderId: string; sessionFileHint?: string | null; settings: Settings },
	params: { to: string; message: string; replyTo?: string; await?: boolean },
	signal?: AbortSignal,
): Promise<AgentToolResult<CoordinationDetails>> {
	const { registry, senderId, sessionFileHint, settings } = deps;
	const to = params.to.trim();
	const message = params.message;
	if (!to) return coordinationErrorResult("A recipient is required.", { op: "send", from: senderId });
	if (!message.trim())
		return coordinationErrorResult("A non-empty message is required.", { op: "send", from: senderId });
	if (to === senderId)
		return coordinationErrorResult("Cannot send a message to yourself.", { op: "send", from: senderId, to });
	const isBroadcast = to === "all";
	if (isBroadcast && params.await)
		return coordinationErrorResult('`await` is invalid with agent://all.', { op: "send", from: senderId, to });
	// Restore parked recipients only when needed; never delay delivery to a live peer.
	if (!isBroadcast && sessionFileHint) {
		const recipient = registry.get(to);
		if (!recipient || recipient.status === "parked") await ensurePersistedRoster(registry, sessionFileHint);
	}

	const targets = isBroadcast ? registry.listVisibleTo(senderId).map(ref => ref.id) : [to];
	const suppressRelay = isBroadcast && targets.includes(MAIN_AGENT_ID);
	const bus = IrcBus.global();
	// Install the waiter before delivery; an idle recipient can answer on wake.
	const timeoutMs = params.await ? normalizeIrcTimeoutMs(cfgIrcTimeoutMs.get(settings)) : undefined;
	const replyAbort = params.await ? new AbortController() : undefined;
	const waitCancelled = new Error("IRC await cancelled");
	const waiting = params.await
		? bus.wait(senderId, { from: to }, timeoutMs ?? DEFAULT_IRC_TIMEOUT_MS, replyAbort?.signal, {
				drainPending: false,
				awaitTarget: { registry, target: to },
			}).then(
				waited => ({ waited, error: null as Error | null }),
				error => ({
					waited: null,
					error: error === waitCancelled ? null : error instanceof Error ? error : new Error(String(error)),
				}),
			)
		: undefined;
	let removeAbort: (() => void) | undefined;
	if (signal && replyAbort) {
		const onAbort = () => replyAbort.abort(signal.reason instanceof Error ? signal.reason : new Error("IRC wait aborted"));
		if (signal.aborted) onAbort();
		else {
			signal.addEventListener("abort", onAbort, { once: true });
			removeAbort = () => signal.removeEventListener("abort", onAbort);
		}
	}
	try {
	const receipts = await Promise.all(
		targets.map(target =>
			bus.send(
				{ from: senderId, to: target, body: message, replyTo: params.replyTo },
				{ suppressRelay, expectsReply: params.await || undefined },
			),
		),
	);
	const delivered = receipts.filter(receipt => receipt.outcome !== "failed");
	let text: string;
	if (isBroadcast) {
		text =
			targets.length === 0
				? "No live peers to broadcast to."
				: `Broadcast delivered to ${delivered.length} of ${targets.length} peer(s).`;
		if (receipts.length) {
			text += `\n${receipts
				.map(receipt =>
					receipt.outcome === "failed"
						? `- ${receipt.to}: failed — ${receipt.error ?? "not running"}`
						: `- ${receipt.to}: ${receipt.outcome}`,
				)
				.join("\n")}`;
		}
	} else {
		const receipt = receipts[0]!;
		const recipient = registry.get(to);
		const unavailable = !recipient || recipient.status === "aborted" || !recipient.session;
		text =
			receipt.outcome === "failed"
				? `Failed: ${to} ${unavailable ? "is not running" : "could not receive the message"}. ${receipt.error ?? ""}`.trimEnd()
				: receipt.outcome === "revived"
					? `Queued for ${to} (was parked; revived).`
					: `Delivered to ${to}.`;
	}
	let waited: IrcMessage | null | undefined;
	if (waiting && timeoutMs !== undefined) {
		if (delivered.length === 0) {
			replyAbort?.abort(waitCancelled);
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
	}
	return {
		content: [{ type: "text", text }],
		details: { op: "send", from: senderId, to, receipts, ...(waited !== undefined ? { waited } : {}) },
		isError: delivered.length === 0 && targets.length > 0,
	};
	} finally {
		replyAbort?.abort(waitCancelled);
		removeAbort?.();
	}
}
