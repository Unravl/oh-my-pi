/**
 * Local-fork IRC extensions for `./bus`: awaited sends (`agent://<id>?await=true`) that fail
 * fast when the awaited peer stops without replying, `expectsReply` delivery options, and
 * inspect-only agents that can never be messaged.
 */
import type { IrcDeliveryReceipt } from "@oh-my-pi/pi-tui/tools/irc";
import type { AgentRegistry } from "../registry/agent-registry";
import type { AgentSession } from "../session/agent-session";
import type { AgentSessionEvent } from "../session/agent-session-events";

/** An awaited peer ended its turn without sending a reply. */
export class IrcAwaitTargetStopped extends Error {
	constructor(target: string) {
		super(`Awaited peer "${target}" stopped without replying.`);
		this.name = "IrcAwaitTargetStopped";
	}
}

/** `IrcBus.send` options; `expectsReply` marks an awaited send so the recipient may side-channel reply. */
export interface IrcSendOptions {
	expectsReply?: boolean;
	suppressRelay?: boolean;
}

/** The peer an `IrcBus.wait` awaits a reply from. */
export interface IrcAwaitTarget {
	registry: AgentRegistry;
	target: string;
}

export function inspectOnlyReceipt(to: string): IrcDeliveryReceipt {
	return {
		to,
		outcome: "failed",
		error: `Agent "${to}" is inspect-only and cannot be messaged or revived. Its transcript remains readable at history://${to}.`,
	};
}

/**
 * Watch the awaited peer; call `onStopped` (once, after unsubscribing) when it is gone, aborted, or
 * ends its turn without replying. Returns the unsubscribe.
 */
export function watchAwaitTarget(awaitTarget: IrcAwaitTarget, onStopped: (error: Error) => void): () => void {
	const { registry, target } = awaitTarget;
	let subscribedSession: AgentSession | null = null;
	let unsubscribeSession: (() => void) | undefined;
	let active = true;
	const stop = (): void => {
		active = false;
		unsubscribeChange();
		unsubscribeSession?.();
	};
	const stopped = (): void => {
		stop();
		onStopped(new IrcAwaitTargetStopped(target));
	};
	// The terminal agent_end follows the peer's entire turn; a side-channel
	// reply may still be in flight, so wait for it before reporting a stop.
	const onSessionEvent = (event: AgentSessionEvent): void => {
		if (event.type !== "agent_end" || event.isTerminal === false) return;
		const session = subscribedSession;
		if (!session) {
			stopped();
			return;
		}
		void session.waitForIrcReplies().then(() => {
			if (!active || registry.get(target)?.session !== session) return;
			stopped();
		});
	};
	const sync = (): void => {
		if (!active) return;
		const ref = registry.get(target);
		if (!ref || ref.status === "aborted") {
			stopped();
			return;
		}
		const session = ref.session;
		if (session && session !== subscribedSession) {
			unsubscribeSession?.();
			subscribedSession = session;
			unsubscribeSession = session.subscribe(onSessionEvent);
		}
	};
	const unsubscribeChange = registry.onChange(sync);
	sync();
	return stop;
}
