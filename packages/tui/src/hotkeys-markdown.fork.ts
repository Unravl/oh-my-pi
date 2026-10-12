/**
 * FORK(council): while a council run is live and its pane is on screen, the
 * expand and scroll chords are overloaded; document that right after the
 * tool-output expansion row of the upstream hotkey reference (markdown), or as
 * a `Council` group of the native `/hotkeys` sheet.
 */
import { type AppKeybinding, formatKeyHint } from "./app-keybindings";
import type { HotkeysMarkdownBindings } from "./hotkeys-markdown";
import type { KeyName } from "./key-hint-format";

declare module "./hotkeys-markdown" {
	interface HotkeysMarkdownBindings {
		/** A council run is live: `hotkeyGroups` appends the `Council` group (native sheet). */
		council?: boolean;
	}
}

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

/** Structural twin of `hotkeys-markdown.ts`'s private key part (hints or connecting prose). */
type CouncilHotkeyPart =
	| { keys: readonly string[]; ids: readonly KeyName[]; action?: AppKeybinding }
	| { text: string };

/** The `Council` hotkey group when `bindings.council` is set; nothing otherwise. */
export function councilHotkeyGroups(
	bindings: HotkeysMarkdownBindings,
): { title: string; rows: { keys: CouncilHotkeyPart[]; action: string }[] }[] {
	if (!bindings.council) return [];
	const act = (action: AppKeybinding): CouncilHotkeyPart => {
		const keys = bindings.keybindings.getKeys(action);
		if (keys.length > 0) return { keys: keys.map(formatKeyHint), ids: keys, action };
		return { keys: [bindings.keybindings.getDisplayString(action) || "Disabled"], ids: [], action };
	};
	const hints = (keys: readonly KeyName[]): CouncilHotkeyPart => ({ keys: keys.map(formatKeyHint), ids: keys });
	return [
		{
			title: "Council",
			rows: [
				{ keys: [act("app.tools.expand")], action: "Expand or collapse the live Council pane" },
				{
					keys: [hints(["pageUp", "pageDown"]), { text: " / " }, hints(["shift+up", "shift+down"])],
					action: "Scroll the expanded Council pane",
				},
				{ keys: [hints(["escape"])], action: "Cancel the Council run" },
			],
		},
	];
}
