/**
 * FORK(council): while a council run is live and its pane is on screen, the
 * expand and scroll chords are overloaded; document that right after the
 * tool-output expansion row of the upstream hotkey reference.
 */
import type { HotkeysMarkdownBindings } from "./hotkeys-markdown";

const EXPAND_ROW_SUFFIX = " | Toggle tool output expansion |";

/** `markdown` (from `buildHotkeysMarkdown`) plus the council-pane row when `councilActive`. */
export function withCouncilHotkeys(
	markdown: string,
	bindings: HotkeysMarkdownBindings,
	councilActive: boolean,
): string {
	if (!councilActive) return markdown;
	const expand = bindings.keybindings.getDisplayString("app.tools.expand") || "Disabled";
	const councilRow = `| \`${expand}\` / \`PgUp\` / \`PgDn\` / \`Shift+Up\` / \`Shift+Down\` / \`Esc\` | Council pane (live run): expand or collapse, scroll while expanded, cancel the run |`;
	const lines = markdown.split("\n");
	const expandIndex = lines.findIndex(line => line.endsWith(EXPAND_ROW_SUFFIX));
	lines.splice(expandIndex < 0 ? lines.length : expandIndex + 1, 0, councilRow);
	return lines.join("\n");
}
