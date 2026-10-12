import { type Component, Ellipsis, truncateToWidth, visibleWidth } from "@oh-my-pi/pi-tui";
import { compact, keyed, node, span, text } from "@oh-my-pi/pi-tui/native/describe";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { theme } from "@oh-my-pi/pi-tui/theme";
import {
	createCachedComponent,
	formatBadge,
	previewLine,
	replaceTabs,
	TRUNCATE_LENGTHS,
} from "@oh-my-pi/pi-tui/render/render-utils";
import { COUNCIL_NATIVE_ROLE } from "./council-native";

/** Collapse a caller-supplied fragment to a single safe, width-bounded display run. */
function bounded(value: string, max: number): string {
	return previewLine(replaceTabs(sanitizeText(value)), max);
}

/**
 * Opens a mirrored phase: `[<label>] <model> · <phase>` plus the durable
 * `history://<agentId>` pointer.
 *
 * The child's turns themselves render through the same assistant and tool
 * components as Main's, so this card is the only row that names the agent —
 * nothing the mirror emits after it carries a label prefix.
 *
 * Natively it is one `omp.council.mirror` row: users icon, label, model badge, phase and the
 * pointer. Its inputs never change, so the node is built once and returned as is.
 */
export function createCouncilTranscriptHeaderCard(options: {
	label: string;
	model: string;
	phase: string;
	agentId: string;
}): Component {
	const { label, model, phase, agentId } = options;
	const modelText = bounded(model, TRUNCATE_LENGTHS.SHORT);
	const phaseText = bounded(phase, TRUNCATE_LENGTHS.SHORT);
	const component = createCachedComponent(
		() => false,
		width => {
			const parts = [theme.fg("customMessageLabel", theme.bold(`[${bounded(label, TRUNCATE_LENGTHS.TITLE)}]`))];
			if (modelText.length > 0) parts.push(formatBadge(modelText, "muted", theme));
			if (phaseText.length > 0) parts.push(theme.fg("dim", phaseText));
			const head = parts.join(" ");

			const pointer = theme.fg("dim", `history://${bounded(agentId, TRUNCATE_LENGTHS.SHORT)}`);
			const lines =
				visibleWidth(head) + 1 + visibleWidth(pointer) <= width ? [`${head} ${pointer}`] : [head, pointer];
			return lines.map(line => truncateToWidth(line, width, Ellipsis.Unicode));
		},
		{ paddingX: 1 },
	);
	const native = node(
		"row",
		{ gap: "sm", align: "baseline", wrap: true, role: `${COUNCIL_NATIVE_ROLE}.mirror` },
		compact([
			node("icon", { name: "users" }, undefined, "icon"),
			keyed(text([span(bounded(label, TRUNCATE_LENGTHS.TITLE), "strong customMessageLabel")]), "label"),
			modelText.length > 0 && node("badge", { text: modelText }, undefined, "model"),
			phaseText.length > 0 && keyed(text([span(phaseText, "muted")]), "phase"),
			keyed(text([span(`history://${bounded(agentId, TRUNCATE_LENGTHS.SHORT)}`, "dim mono")]), "pointer"),
		]),
	);
	component.describe = () => native;
	return component;
}
