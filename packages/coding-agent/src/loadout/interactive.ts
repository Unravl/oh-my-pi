/**
 * TUI-only loadout bindings: status-bar repaint on tag changes and the `~`
 * cycle key on an empty main composer (off → first → … → last → off).
 */
import { isKeyRelease, parseKey } from "@oh-my-pi/pi-tui";
import { formatDoubleTap } from "@oh-my-pi/pi-tui/app-keybindings";
import { onStatusLineLoadoutTagChange } from "@oh-my-pi/pi-tui/status-line/loadout-tag.fork";
import { logger } from "@oh-my-pi/pi-utils";
import type { InteractiveModeContext } from "../modes/types";
import { findLoadoutRuntime } from "./runtime";

/** Legacy terminals send Shift+` as the text `~`; kitty CSI-u forms parse to the shifted ids. */
const CYCLE_KEYS: Record<string, true> = { "~": true, "shift+~": true, "shift+`": true };

const bound = new WeakSet<InteractiveModeContext>();

/** Wires the loadout status-bar repaint and the `~` cycle key into interactive mode; idempotent per context. */
export function bindLoadoutInteractive(ctx: InteractiveModeContext): void {
	if (bound.has(ctx)) return;
	bound.add(ctx);

	onStatusLineLoadoutTagChange(() => {
		ctx.statusLine.invalidate();
		ctx.ui.requestRender();
	});

	let pendingSteps = 0;
	let draining = false;
	// A loadout that failed to activate: the next press moves past it instead of retrying it.
	let lastFailed: { name: string; from: string | undefined } | undefined;

	const drain = async (): Promise<void> => {
		while (pendingSteps > 0) {
			if (ctx.session.isStreaming) {
				ctx.showStatus("Loadout change will apply when the current turn finishes.");
				await ctx.session.waitForIdle();
			}
			const steps = pendingSteps;
			pendingSteps = 0;
			const runtime = findLoadoutRuntime(ctx.session);
			if (!runtime) return;
			const snapshot = await runtime.store.read();
			const order = [...snapshot.loadouts.keys()];
			const activeName = runtime.active?.name;
			if (order.length === 0 && activeName === undefined) {
				ctx.showStatus("No loadouts — create one with /loadout new");
				return;
			}
			const from = lastFailed && lastFailed.from === activeName ? lastFailed.name : activeName;
			// A deleted active definition yields indexOf -1, i.e. counts as off.
			const position = from === undefined ? 0 : order.indexOf(from) + 1;
			const next = (position + steps) % (order.length + 1);
			ctx.showModelCycleTrack([{ label: "off" }, ...order.map(label => ({ label }))], next);
			if (next === 0) {
				await runtime.deactivate({ record: true, switchLiveModel: true, announce: false });
				lastFailed = undefined;
			} else {
				const name = order[next - 1];
				const ok = await runtime.activate(name, { switchLiveModel: true, announce: false });
				lastFailed = ok ? undefined : { name, from: activeName };
			}
		}
	};
	const startDrain = (): void => {
		if (draining || pendingSteps === 0) return;
		draining = true;
		drain()
			.catch((error: unknown) => {
				pendingSteps = 0;
				ctx.showError(error instanceof Error ? error.message : String(error));
			})
			.finally(() => {
				draining = false;
				startDrain();
			});
	};

	ctx.ui.addInputListener(data => {
		if (isKeyRelease(data)) return undefined;
		const key = parseKey(data);
		if (key === undefined || !CYCLE_KEYS[key]) return undefined;
		if (ctx.ui.getFocused() !== ctx.editor) return undefined;
		if (ctx.editor.getText().trim()) return undefined;
		const runtime = findLoadoutRuntime(ctx.session);
		if (!runtime) return undefined;
		if (!runtime.active && runtime.store.cachedNames().length === 0) {
			// The cache may predate a loadout made in another process; listeners cannot await, so re-read now.
			let names: readonly string[] = [];
			try {
				names = runtime.store.readNamesSync();
			} catch (error) {
				logger.debug("Failed to read loadouts", { error: error instanceof Error ? error.message : String(error) });
			}
			// No loadouts: `~` types normally.
			if (names.length === 0) return undefined;
		}
		if (ctx.focusedAgentId) {
			ctx.showStatus(`Loadouts apply to the main session — press ${formatDoubleTap("left")} to return first`);
			return { consume: true };
		}
		pendingSteps++;
		startDrain();
		return { consume: true };
	});
}
