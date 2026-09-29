/**
 * FORK(stream-healing): schema-aware tool-call healing plus a stripped-DSML stage.
 *
 * Replaces the Kimi / DSML tool-call scanner built by {@link StreamMarkupHealing}:
 *
 * - Both grammars receive the request's tool schemas. The XML/DSML tagset
 *   carries no type information on `<parameter>` unless the model emits
 *   `string="…"`, so without the schemas every value that happens to parse as
 *   JSON is decoded: a `write` whose `content` is a JSON document arrives as an
 *   object, a `bash` whose `command` is `42` arrives as a number, and the call
 *   fails argument validation. Declared string-only parameters are read verbatim.
 * - DSML additionally pipes the exact-token grammar's visible text through the
 *   plain Anthropic tagset, which heals envelopes whose `｜DSML｜` special tokens
 *   were stripped upstream (bare `<tool_calls>` / `<invoke name="…">` /
 *   `<parameter name="…">`). The exact-token grammar cannot match those, so they
 *   would otherwise reach the user as visible text with no tool calls at all.
 */
import { createInbandScanner } from "../dialect/factory";
import type { InbandScanEvent, InbandScanner, InbandTool } from "../dialect/types";
import type { StreamMarkupHealingOptions } from "./stream-markup-healing";

declare module "./stream-markup-healing" {
	interface StreamMarkupHealingOptions {
		/** Tool schemas for the current request; string-typed parameters are read verbatim. */
		readonly tools?: readonly InbandTool[];
	}
}

/** Feed one stage's `text` events to `next`; already-resolved events pass through in stream order. */
function pipeText(events: readonly InbandScanEvent[], next: InbandScanner): InbandScanEvent[] {
	const out: InbandScanEvent[] = [];
	for (const event of events) {
		if (event.type === "text") out.push(...next.feed(event.text));
		else out.push(event);
	}
	return out;
}

/** Two tool-call grammars in series: `second` only sees the text `first` left visible. */
class PipedInbandScanner implements InbandScanner {
	readonly #first: InbandScanner;
	readonly #second: InbandScanner;

	constructor(first: InbandScanner, second: InbandScanner) {
		this.#first = first;
		this.#second = second;
	}

	feed(text: string): InbandScanEvent[] {
		return pipeText(this.#first.feed(text), this.#second);
	}

	flush(): InbandScanEvent[] {
		const tail = pipeText(this.#first.flush(), this.#second);
		tail.push(...this.#second.flush());
		return tail;
	}
}

/** The fork's tool-call scanner for `options.pattern`, or `undefined` to keep upstream's. */
export function createForkToolScanner(options: StreamMarkupHealingOptions): InbandScanner | undefined {
	const tools = options.tools;
	if (options.pattern === "kimi") return createInbandScanner("kimi", { tools });
	if (options.pattern === "dsml") {
		return new PipedInbandScanner(
			createInbandScanner("xml", { tools, xmlTagset: "dsml" }),
			createInbandScanner("xml", { tools }),
		);
	}
	return undefined;
}
