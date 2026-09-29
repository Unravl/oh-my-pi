/**
 * FORK(irc): IRC write-card tweaks for `agent://<id>?await=true` sends.
 */
import type { Theme } from "../theme/theme";
import { type CardToolResult, firstText, safe } from "./result-card";
import type { CoordinationDetails } from "./wait";

/** Recipient as addressed, without the `?replyTo=…` / `?await=true` query. */
export function ircRecipientTarget(to: string): string {
	const queryIndex = to.indexOf("?");
	return queryIndex < 0 ? to : to.slice(0, queryIndex);
}

/**
 * Awaited `agent://` sends consume the reply from the bus rather than emitting a
 * separate incoming card, so surface it on the write card even with a receipt.
 * `preview` renders a body block in the card's tool-output tone.
 */
export function ircAwaitedReplyLines(
	result: CardToolResult | undefined,
	details: CoordinationDetails | undefined,
	delivered: number,
	preview: (body: string) => string[],
	theme: Theme,
): string[] {
	if (!result || !details || !Object.hasOwn(details, "waited") || delivered <= 0) return [];
	if (details.waited) {
		return [theme.fg("muted", `Reply from ${safe(details.waited.from)}:`), ...preview(details.waited.body)];
	}
	const note = firstText(result).split("\n").slice(1).join("\n").trim();
	return note ? preview(note) : [];
}
