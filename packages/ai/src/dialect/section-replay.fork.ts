/**
 * FORK(stream-healing): replay tool-call wrapper sections that produced no call.
 *
 * The Anthropic-tagset and DeepSeek in-band scanners drop every byte inside a
 * tool-call wrapper/envelope that is not part of a call. A stray `<tool_calls>`
 * in prose — or DeepSeek V4's half-degenerate envelopes (a `<｜DSML｜tool_calls>`
 * wrapper around plain `<invoke>` tags) — would otherwise silently delete the
 * rest of the turn. The scanners record the bytes they consume inside a section
 * here; when the section closes without producing a single tool call, the bytes
 * are replayed verbatim as text, so downstream healers (e.g. the stripped-DSML
 * stage in `stream-markup-healing.fork.ts`) can still recover the calls.
 *
 * A whitespace-only body is template padding, not content, and stays dropped.
 * A truncated `<invoke>` also stays dropped: that is a cut-off call, not prose.
 */
import type { InbandScanEvent } from "./types";

export class SectionReplay {
	#raw = "";
	#produced = false;

	/** A section opened; `raw` is whatever opening markup should be replayed with the body. */
	open(raw = ""): void {
		this.#raw = raw;
		this.#produced = false;
	}

	/** Record consumed section bytes. */
	append(text: string): void {
		this.#raw += text;
	}

	/** The section produced a tool call, so it was real markup and is never replayed. */
	markProduced(): void {
		this.#produced = true;
	}

	/**
	 * Leave the section, replaying its bytes as a text event when it produced no
	 * call. Returns whether any bytes were pending (i.e. a section was still open).
	 */
	close(events: InbandScanEvent[]): boolean {
		const pending = this.#raw.length > 0;
		if (!this.#produced && this.#raw.trim().length > 0) events.push({ type: "text", text: this.#raw });
		this.#raw = "";
		this.#produced = false;
		return pending;
	}
}
