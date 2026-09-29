/**
 * Local-fork IRC side-channel replies for `./irc-bridge`: when a peer awaits an answer
 * (`agent://<id>?await=true`) from a busy recipient (streaming without async jobs, or idle in
 * plan mode), an ephemeral turn answers on the recipient's behalf.
 */
import type { IrcMessage } from "@oh-my-pi/pi-tui/tools/irc";
import { logger, prompt } from "@oh-my-pi/pi-utils";
import { IrcBus } from "../irc/bus";
import ircSideChannelReplyTemplate from "../prompts/system/irc-side-channel-reply.md" with { type: "text" };
import { cfgAsyncEnabled } from "../tools/settings";
import type { IrcBridge, IrcBridgeHost } from "./irc-bridge";
import type { CustomMessage } from "./messages";

/** Whether this delivery gets a side-channel auto-reply; hosts without the fork surfaces never do. */
export function shouldAutoReply(
	host: IrcBridgeHost,
	opts: { expectsReply?: boolean } | undefined,
	streaming: boolean,
	planModeIdle: boolean,
): boolean {
	if (!opts?.expectsReply || !host.settings || !host.runEphemeralTurn) return false;
	return (streaming && !cfgAsyncEnabled.get(host.settings)) || planModeIdle;
}

/** Run the side-channel reply turn in the background, tracked as an in-flight IRC reply. */
export function startIrcAutoReply(bridge: IrcBridge, host: IrcBridgeHost, msg: IrcMessage): void {
	bridge.trackReply(runAutoReply(bridge, host, msg));
}

async function runAutoReply(bridge: IrcBridge, host: IrcBridgeHost, msg: IrcMessage): Promise<void> {
	if (!host.runEphemeralTurn) return;
	try {
		const { replyText } = await host.runEphemeralTurn({
			promptText: prompt.render(ircSideChannelReplyTemplate, {
				from: msg.from,
				message: msg.body,
				replyTo: msg.replyTo ?? "",
			}),
		});
		const body = replyText.trim();
		if (!body || host.isDisposed()) return;
		const record: CustomMessage = {
			role: "custom",
			customType: "irc:autoreply",
			content: `[IRC you → \`${msg.from}\` (auto)]\n\n${body}`,
			display: true,
			details: { to: msg.from, body, replyTo: msg.id },
			attribution: "agent",
			timestamp: Date.now(),
		};
		void host.emitSessionEvent({ type: "irc_message", message: record });
		bridge.queueAside([record]);
		const receipt = await IrcBus.global().send({ from: msg.to, to: msg.from, body, replyTo: msg.id });
		if (receipt.outcome === "failed") {
			logger.warn("IRC auto-reply delivery failed", { to: msg.from, error: receipt.error });
		}
	} catch (error) {
		logger.warn("IRC auto-reply turn failed", { from: msg.from, error: String(error) });
	}
}
