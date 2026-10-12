/**
 * FORK(loadout): the active loadout tag (`[name]` / `[name*]`), drawn in orange
 * before the working directory. Keyed by session, so a focused subagent view
 * (a different session) shows none.
 */
import { sanitizeStatusText } from "../chrome/shared";
import { span } from "../native/describe";
import { theme } from "../theme";
import { FG_RESET, fgAnsi } from "../theme/color";
import type { RenderedSegment, SegmentContext, SegmentView, StatusLineSegment } from "./types";

/** xterm-256 colour 208: exact in truecolor and 256-colour modes. */
const LOADOUT_TAG_COLOR = "#ff8700";

const tags = new WeakMap<object, string>();
const listeners = new Set<() => void>();

/** Tag text without brackets ("name" or "name*"); undefined or "" clears. */
export function setStatusLineLoadoutTag(session: object, tag: string | undefined): void {
	const next = tag === "" ? undefined : tag;
	if (tags.get(session) === next) return;
	if (next === undefined) tags.delete(session);
	else tags.set(session, next);
	for (const listener of listeners) listener();
}

/** Repaint hook; returns an unsubscribe function. */
export function onStatusLineLoadoutTagChange(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Decorates the path segment with the orange `[tag] ` prefix when its session has a tag. */
export function withLoadoutTag(segment: StatusLineSegment): StatusLineSegment {
	return {
		id: segment.id,
		render(ctx: SegmentContext): RenderedSegment {
			const rendered = segment.render(ctx);
			const tag = tags.get(ctx.session);
			if (!tag || !rendered.visible) return rendered;
			const label = `${fgAnsi(LOADOUT_TAG_COLOR, theme.getColorMode())}[${sanitizeStatusText(tag)}]${FG_RESET}`;
			return { visible: true, content: `${label} ${rendered.content}` };
		},
		describe(ctx: SegmentContext): SegmentView | null {
			const view = segment.describe(ctx);
			const tag = tags.get(ctx.session);
			if (!tag || !view) return view;
			// Native spans take only semantic/theme tokens; `warning` is the nearest hue to orange.
			return { ...view, spans: [span(`[${sanitizeStatusText(tag)}] `, "warning"), ...view.spans] };
		},
	};
}
