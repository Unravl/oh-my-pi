/**
 * Fork-local Council wiring for {@link InteractiveMode}. `interactive-mode.ts` keeps only thin
 * `FORK(council)` hooks: the Council pane and {@link CouncilController} fields, their lifecycle
 * calls, and the context members `CouncilController` consumes.
 */
import { Markdown, Spacer, Text, type TUI } from "@oh-my-pi/pi-tui";
import { DynamicBorder } from "@oh-my-pi/pi-tui/chrome/dynamic-border";
import { TranscriptBlock } from "@oh-my-pi/pi-tui/chrome/transcript-container";
import { buildHotkeysMarkdown } from "@oh-my-pi/pi-tui/hotkeys-markdown";
import { withCouncilHotkeys } from "@oh-my-pi/pi-tui/hotkeys-markdown.fork";
import { getMarkdownTheme, theme } from "@oh-my-pi/pi-tui/theme";
import type { Settings } from "../config/settings";
import { cfgPlanEnabled } from "../plan-mode/settings";
import { CouncilPaneComponent } from "./components/council-pane";
import type { InteractiveModeContext } from "./types";

/** Build the Council pane mounted between the transcript and the pending-messages band. */
export function createCouncilPane(ui: TUI, getEditorMaxHeight: () => number): CouncilPaneComponent {
	return new CouncilPaneComponent({
		tui: ui,
		getTerminalRows: () => ui.terminal.rows,
		getEditorMaxHeight,
	});
}

/** Mode flags consulted by the Council plan-approval handoff. */
interface CouncilPlanModeHost {
	readonly planModeEnabled: boolean;
	readonly goalModeEnabled: boolean;
	readonly goalModePaused: boolean;
	readonly vibeModeEnabled: boolean;
	readonly settings: Settings;
}

/**
 * Enter plan mode for the Council plan-approval handoff, or explain precisely why it cannot.
 *
 * Idempotent and one-way: unlike `handlePlanModeCommand` this never toggles plan mode *off*, so a
 * council run that finishes while the operator is already planning does not eject them. The
 * `plan.enabled` check is mandatory here because `#enterPlanMode` deliberately omits it — the
 * startup-default path wants to bypass the setting, the council handoff must respect it.
 */
export async function enterCouncilPlanMode(
	host: CouncilPlanModeHost,
	enterPlanMode: () => Promise<void>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
	if (host.planModeEnabled) return { ok: true };
	if (host.goalModeEnabled || host.goalModePaused) return { ok: false, reason: "goal mode is active" };
	if (host.vibeModeEnabled) return { ok: false, reason: "vibe mode is active" };
	if (!cfgPlanEnabled.get(host.settings)) {
		return { ok: false, reason: "plan mode is disabled in settings (plan.enabled)" };
	}
	await enterPlanMode();
	return host.planModeEnabled ? { ok: true } : { ok: false, reason: "plan mode could not be entered" };
}

/**
 * `/hotkeys` while a Council run is live: the upstream reference plus the council-pane chords row
 * (same panel `CommandController.handleHotkeysCommand` presents).
 */
export function showCouncilHotkeys(ctx: InteractiveModeContext): void {
	const bindings = { keybindings: ctx.keybindings };
	const block = new TranscriptBlock();
	block.addChild(new DynamicBorder());
	block.addChild(new Text(theme.bold(theme.fg("accent", "Keyboard Shortcuts")), 1, 0));
	block.addChild(new Spacer(1));
	block.addChild(
		new Markdown(withCouncilHotkeys(buildHotkeysMarkdown(bindings), bindings, true).trim(), 1, 1, getMarkdownTheme()),
	);
	block.addChild(new DynamicBorder());
	ctx.presentCommandOutput(block);
}
