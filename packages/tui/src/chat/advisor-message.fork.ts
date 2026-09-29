/**
 * FORK(advisor-source): advisor-card source attribution for council rosters.
 * The card title names the note source (`<advisor> · <model>`, or the distinct
 * models / advisor count for mixed batches); only mixed batches keep the
 * per-note `[label]`. Upstream `advisor-message.ts` only calls
 * {@link advisorCardSources}.
 */
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { Component } from "../tui";
import { visibleWidth } from "../utils";
import { replaceTabs, truncateMiddleToWidth } from "../render/render-utils";
import { Ellipsis, truncateToWidth } from "../render";
import type { Theme } from "../theme";
import type { AdvisorNote } from "./messages";

declare module "./messages" {
	interface AdvisorNote {
		/** Resolved model of the producing advisor, when the host records it (fork council rosters). */
		model?: string;
	}
}

/**
 * Roster names come from project-level `WATCHDOG.yml` (untrusted repo input) and
 * are promoted into the card title, where `truncateMiddleToWidth` requires
 * plain single-line text.
 */
function sanitizeSourceLabel(text: string | undefined): string | undefined {
	const label = text ? replaceTabs(sanitizeText(text)).replace(/\s+/g, " ").trim() : "";
	return label.length > 0 ? label : undefined;
}

/** Header: `Advisor <source> [· <n> notes · <k> blockers]`. */
class AdvisorSourceHeader implements Component {
	readonly #meta: readonly string[];
	/** Best-first source labels (advisor name + model); the last is clipped when nothing fits. */
	readonly #sourceCandidates: readonly string[];
	readonly #uiTheme: Theme;
	#cache: { width: number; lines: readonly string[] } | undefined;

	constructor(meta: readonly string[], sourceCandidates: readonly string[], uiTheme: Theme) {
		this.#meta = meta;
		this.#sourceCandidates = sourceCandidates;
		this.#uiTheme = uiTheme;
	}

	invalidate(): void {
		this.#cache = undefined;
	}

	render(width: number): readonly string[] {
		width = Math.max(1, width);
		if (this.#cache?.width === width) return this.#cache.lines;
		const uiTheme = this.#uiTheme;
		const tag = uiTheme.fg("customMessageLabel", uiTheme.bold(`${uiTheme.status.info} Advisor`));
		const metaText = this.#meta.join(uiTheme.sep.dot);
		// `tag SPACE source [dot meta]`. Reserve the model before the roster name
		// and before `meta`, so the final per-line truncate can never undo it.
		const budgetWithMeta = width - visibleWidth(tag) - 1 - visibleWidth(metaText) - visibleWidth(uiTheme.sep.dot);
		const budgetWithoutMeta = width - visibleWidth(tag) - 1;
		let source = this.#sourceCandidates.find(c => visibleWidth(c) <= budgetWithMeta) ?? "";
		let showMeta = true;
		if (source.length === 0 && this.#sourceCandidates.length > 0) {
			showMeta = false;
			source =
				this.#sourceCandidates.find(c => visibleWidth(c) <= budgetWithoutMeta) ??
				truncateMiddleToWidth(
					this.#sourceCandidates[this.#sourceCandidates.length - 1],
					Math.max(0, budgetWithoutMeta),
				);
		}
		const head = source.length > 0 ? `${tag} ${uiTheme.fg("muted", source)}` : tag;
		const tail =
			showMeta && metaText.length > 0
				? `${source.length > 0 ? uiTheme.fg("dim", uiTheme.sep.dot) : " "}${uiTheme.fg("dim", metaText)}`
				: "";
		const lines = [truncateToWidth(`${head}${tail}`, width, Ellipsis.Unicode)];
		this.#cache = { width, lines };
		return lines;
	}
}

/**
 * Source attribution for one advisor card. `header` is undefined when no note
 * carries a name or model (the upstream header renders unchanged). `notes` are
 * the display notes: `advisor` holds the per-note label for mixed batches and is
 * cleared for homogeneous ones, whose source the title already names.
 */
export function advisorCardSources(
	notes: readonly AdvisorNote[],
	meta: readonly string[],
	uiTheme: Theme,
): { header: Component | undefined; notes: AdvisorNote[] } {
	// Roster name of a note, or undefined for the implicit "default" advisor.
	const names = notes.map(note => {
		const name = sanitizeSourceLabel(note.advisor);
		return name === "default" ? undefined : name;
	});
	const models = notes.map(note => sanitizeSourceLabel(note.model));
	// A source is the (name, model) pair, and an absent half counts: a named note
	// batched with an unlabeled or legacy one is two sources, not one.
	const distinctSources = new Set(notes.map((_, i) => `${names[i] ?? ""}\u0000${models[i] ?? ""}`));
	const mixed = distinctSources.size > 1;
	// Mixed cards keep a per-note label because one header cannot always fit every
	// selector. Computed over the whole batch so a hidden note from a second
	// advisor still marks the visible ones.
	const labeled = notes.map((note, i) => ({ ...note, advisor: mixed ? (names[i] ?? models[i]) : undefined }));
	const distinctModels = [...new Set(models.filter((m): m is string => m !== undefined))];
	// Best first; the last entry is the one that gets clipped if nothing fits.
	const sourceCandidates: string[] = mixed
		? [distinctModels.join(uiTheme.sep.dot), `${distinctSources.size} advisors`].filter(c => c.length > 0)
		: [names[0] && models[0] ? `${names[0]}${uiTheme.sep.dot}${models[0]}` : "", models[0] ?? names[0] ?? ""].filter(
				c => c.length > 0,
			);
	return {
		header: sourceCandidates.length > 0 ? new AdvisorSourceHeader(meta, sourceCandidates, uiTheme) : undefined,
		notes: labeled,
	};
}
