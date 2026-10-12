/**
 * `/council demo` playback in the TUI: plays the mock run from `council/demo.ts` through the real
 * council surfaces — the pane, live-only lifecycle and summary cards, a convene tool card, and the
 * plan-review overlay — so their look can be tuned without a paid, slow council.
 *
 * Nothing here reaches the coordinator, the session journal, or the disk: cards are mounted with
 * `present` (live-only, gone on the next transcript rebuild), the summary card hydrates from memory,
 * and the pane is driven through {@link CouncilDemoPaneHost.renderPane}, never the real update path
 * (no plan-approval trigger, no transcript mirror, no observed-run bookkeeping).
 */
import type { Component, OverlayHandle, TUI } from "@oh-my-pi/pi-tui";
import { ToolExecutionComponent } from "@oh-my-pi/pi-tui/chat/tool-execution";
import { editorKey } from "@oh-my-pi/pi-tui/chrome/keybinding-hints";
import { PlanReviewOverlay } from "@oh-my-pi/pi-tui/overlays/plan-review-overlay";
import {
	PLAN_REVIEW_VALIDATE_OPTION,
	withNativePlanReviewHeader,
} from "@oh-my-pi/pi-tui/overlays/plan-review-overlay.fork";
import type { Settings } from "../../config/settings";
import type { CouncilCoordinatorSnapshot } from "../../council/coordinator";
import {
	buildCouncilDemoConsult,
	buildCouncilDemoFinalManifest,
	buildCouncilDemoRun,
	buildCouncilDemoStill,
	COUNCIL_DEMO_AGENT_IDS,
	COUNCIL_DEMO_FINDING_SUMMARIES,
	COUNCIL_DEMO_PLAN,
	type CouncilDemoCard,
	type CouncilDemoScenario,
	councilDemoAdjudications,
	councilDemoAgentLabel,
	councilDemoCancelCard,
	councilDemoCancelling,
	councilDemoInterrupted,
	councilDemoSummary,
	councilDemoTerminalCard,
} from "../../council/demo";
import { COUNCIL_RUN_MESSAGE_TYPE, COUNCIL_SUMMARY_MESSAGE_TYPE } from "../../council/events";
import { type CouncilManifest, isCouncilTerminalState } from "../../council/state";
import { summarizeCouncilRun } from "../../council/stats";
import { councilArtifactUrl } from "../../council/storage";
import type { AgentSession } from "../../session/agent-session";
import type { SessionManager } from "../../session/session-manager";
import type { Tool } from "../../tools";
import { ConveneTool } from "../../tools/convene";
import { createCouncilRunEventCard, createCouncilSummaryCard } from "../components/council-cards";
import { describeCouncilStats, renderCouncilStatsHeader } from "../components/council-stats";
import type { CouncilSummaryManifestLoader } from "../components/council-summary";
import { cfgTerminalShowImages } from "../settings";

const START_STATUS = "Council demo: mock data, no model calls, nothing saved. /council demo stop to end.";
/** How long the mock cancellation "drains" before the interrupted frame, like a real child abort. */
const CANCEL_DRAIN_MS = 1_200;
/** The options the real council plan approval offers (`InteractiveMode.handlePlanApproval`). */
const PLAN_APPROVAL_OPTIONS = [
	"Approve and execute",
	"Approve and compact context",
	"Approve and keep context",
	"Refine plan",
	PLAN_REVIEW_VALIDATE_OPTION,
	"Save and quit",
];

/** The slice of the interactive context the demo draws through. */
export interface CouncilDemoContext {
	readonly ui: TUI;
	readonly session: AgentSession;
	readonly sessionManager: SessionManager;
	readonly settings: Settings;
	readonly toolOutputExpanded: boolean;
	readonly hideToolActivity: boolean;
	present(content: Component | readonly Component[]): void;
	showStatus(message: string, options?: { dim?: boolean }): void;
	showError(message: string): void;
}

/** What the owning `CouncilController` lends the demo. */
export interface CouncilDemoPaneHost {
	/** Project a mock snapshot onto the pane (a terminal one hides it), or hide it with `undefined`. */
	renderPane(snapshot: CouncilCoordinatorSnapshot | undefined): void;
	/** Live session advisor marker, as the real projection applies it to Main-run rows. */
	mainAdvisor(): boolean;
}

export class CouncilDemo {
	readonly #ctx: CouncilDemoContext;
	readonly #host: CouncilDemoPaneHost;
	/** Bumped on every stop/start/cancel so a stale timer callback is inert. */
	#generation = 0;
	#timer: NodeJS.Timeout | undefined;
	/** The pane scenario that owns the pane, if any. */
	#pane: "run" | "still" | undefined;
	/** The snapshot on the pane right now. */
	#snapshot: CouncilCoordinatorSnapshot | undefined;
	#cancelling = false;
	#overlay: OverlayHandle | undefined;
	#consult: { component: ToolExecutionComponent; toolCallId: string } | undefined;

	constructor(ctx: CouncilDemoContext, host: CouncilDemoPaneHost) {
		this.#ctx = ctx;
		this.#host = host;
	}

	/** Whether a pane demo (`run` / `still`) is on screen, so Ctrl+O and Esc belong to it. */
	get paneActive(): boolean {
		return this.#pane !== undefined;
	}

	play(scenario: Exclude<CouncilDemoScenario, "stop">): void {
		this.stop();
		const generation = this.#generation;
		this.#ctx.showStatus(START_STATUS);
		switch (scenario) {
			case "run":
				this.#playRun(generation);
				return;
			case "still":
				this.#pane = "still";
				this.#showFrame(buildCouncilDemoStill(Date.now()));
				return;
			case "consult":
				this.#playConsult(generation);
				return;
			case "plan":
				this.#playPlan();
				return;
		}
	}

	/** End whatever demo is playing, silently. Returns whether anything was playing. */
	stop(): boolean {
		this.#generation++;
		this.#clearTimer();
		const playing = this.#pane !== undefined || this.#overlay !== undefined || this.#consult !== undefined;
		const overlay = this.#overlay;
		this.#overlay = undefined;
		if (overlay) {
			overlay.hide();
			this.#ctx.ui.requestRender();
		}
		const consult = this.#consult;
		this.#consult = undefined;
		consult?.component.updateResult(
			{ content: [{ type: "text", text: "Council demo stopped." }], isError: true },
			false,
			consult.toolCallId,
		);
		if (this.#pane) {
			this.#pane = undefined;
			this.#snapshot = undefined;
			this.#cancelling = false;
			this.#host.renderPane(undefined);
		}
		return playing;
	}

	/**
	 * Esc / native Cancel on a pane demo: the run says it is cancelling, drains briefly, then lands an
	 * interrupted terminal frame with the cancel, terminal, and summary cards a real cancel produces.
	 */
	cancel(): boolean {
		const snapshot = this.#snapshot;
		if (!this.#pane || !snapshot || this.#cancelling) return false;
		this.#generation++;
		this.#clearTimer();
		const generation = this.#generation;
		this.#cancelling = true;
		this.#ctx.showStatus("Cancelling council run…");
		this.#showFrame(councilDemoCancelling(snapshot, Date.now()));
		this.#presentCard(snapshot.manifest.runId, councilDemoCancelCard(snapshot.manifest.runId));
		this.#schedule(generation, CANCEL_DRAIN_MS, () => this.#land(councilDemoInterrupted(snapshot, Date.now())));
		return true;
	}

	/** A transcript click on a demo child: say where it would go instead of opening an empty hub. */
	openAgent(agentId: string): boolean {
		const label = councilDemoAgentLabel(agentId);
		if (!label) return false;
		this.#ctx.showStatus(`Council demo: ${label}'s transcript would open here.`);
		return true;
	}

	#playRun(generation: number): void {
		const run = buildCouncilDemoRun(Date.now());
		this.#pane = "run";
		const step = (index: number): void => {
			const frame = run.frames[index];
			if (!frame) return;
			if (isCouncilTerminalState(frame.snapshot.manifest.state)) {
				this.#land(frame.snapshot);
				return;
			}
			this.#showFrame(frame.snapshot);
			if (frame.card) this.#presentCard(frame.snapshot.manifest.runId, frame.card);
			const next = run.frames[index + 1];
			if (next) this.#schedule(generation, next.delayMs, () => step(index + 1));
		};
		step(0);
	}

	/** The terminal frame: the pane hides as for a real run, then the terminal and summary cards land. */
	#land(terminal: CouncilCoordinatorSnapshot): void {
		this.#pane = undefined;
		this.#snapshot = undefined;
		this.#cancelling = false;
		this.#host.renderPane(terminal);
		const manifest = terminal.manifest;
		this.#presentCard(manifest.runId, councilDemoTerminalCard(manifest));
		this.#presentSummary(manifest);
	}

	#showFrame(snapshot: CouncilCoordinatorSnapshot): void {
		this.#snapshot = snapshot;
		this.#host.renderPane(snapshot);
	}

	#presentCard(runId: string, card: CouncilDemoCard): void {
		this.#ctx.present(
			createCouncilRunEventCard(
				{
					role: "custom",
					customType: COUNCIL_RUN_MESSAGE_TYPE,
					content: card.content,
					display: true,
					details: {
						runId,
						eventKind: card.kind,
						...(card.round === undefined ? {} : { round: card.round }),
						manifestUrl: councilArtifactUrl(runId, "manifest.json"),
						...(card.stats ? { stats: card.stats } : {}),
					},
					timestamp: Date.now(),
				},
				// No loader: the terminal card renders its persisted stats, exactly as a rebuilt one does.
				undefined,
				() => this.#ctx.ui.requestRender(),
			),
		);
	}

	#presentSummary(manifest: CouncilManifest): void {
		const { content, details } = councilDemoSummary(manifest);
		const hydration = {
			manifest,
			adjudications: councilDemoAdjudications(manifest),
			findingSummaries: COUNCIL_DEMO_FINDING_SUMMARIES,
			resolvableAgentIds: COUNCIL_DEMO_AGENT_IDS,
		};
		const loader: CouncilSummaryManifestLoader = async (_details, signal) => {
			if (signal.aborted) throw signal.reason;
			return hydration;
		};
		// Mock artifacts have no file on disk, so every `local://` link stays text.
		loader.resolveLocalPath = () => undefined;
		this.#ctx.present(
			createCouncilSummaryCard(
				{
					role: "custom",
					customType: COUNCIL_SUMMARY_MESSAGE_TYPE,
					content,
					display: true,
					details,
					timestamp: Date.now(),
				},
				loader,
				() => this.#ctx.ui.requestRender(),
				agentId => this.openAgent(agentId),
			),
		);
	}

	#playConsult(generation: number): void {
		let tool: Tool;
		try {
			// Only the tool's describe hooks run; the demo never executes it.
			tool = new ConveneTool(this.#ctx.session.getToolSession());
		} catch (error) {
			this.#ctx.showError(`Council demo: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		const consult = buildCouncilDemoConsult(Date.now());
		const component = new ToolExecutionComponent(
			"convene",
			consult.args,
			{ showImages: cfgTerminalShowImages.get(this.#ctx.settings) },
			tool,
			this.#ctx.ui,
			this.#ctx.sessionManager.getCwd(),
			consult.toolCallId,
		);
		component.setExpanded(this.#ctx.toolOutputExpanded);
		component.setToolActivityVisible(!this.#ctx.hideToolActivity);
		component.setArgsComplete(consult.toolCallId);
		component.setExecutionStarted(consult.toolCallId);
		this.#consult = { component, toolCallId: consult.toolCallId };
		this.#ctx.present(component);
		const step = (index: number): void => {
			const frame = consult.frames[index];
			if (!frame) return;
			component.updateResult(frame.result, frame.partial, consult.toolCallId);
			this.#ctx.ui.requestRender();
			if (!frame.partial) {
				this.#consult = undefined;
				return;
			}
			const next = consult.frames[index + 1];
			if (next) this.#schedule(generation, next.delayMs, () => step(index + 1));
		};
		step(0);
	}

	/** The council plan-approval overlay over the mock plan; every exit only closes it. */
	#playPlan(): void {
		const manifest = buildCouncilDemoFinalManifest(Date.now());
		const stats = summarizeCouncilRun(manifest, councilDemoAdjudications(manifest), {
			mainAdvisor: this.#host.mainAdvisor(),
		});
		const header = withNativePlanReviewHeader(
			renderCouncilStatsHeader(stats, Math.max(40, this.#ctx.ui.terminal.columns || 80)),
			describeCouncilStats(stats),
		);
		const close = (status: string): void => {
			const handle = this.#overlay;
			if (!handle) return;
			this.#overlay = undefined;
			handle.hide();
			this.#ctx.ui.requestRender();
			this.#ctx.showStatus(status);
		};
		const overlay = new PlanReviewOverlay(
			COUNCIL_DEMO_PLAN,
			{
				promptTitle: "Plan mode - next step",
				options: PLAN_APPROVAL_OPTIONS,
				helpText: `${editorKey("tui.select.cancel")} cancel`,
				header,
			},
			{
				onPick: choice => close(`Council demo: picked "${choice}"`),
				onCancel: () => close("Council demo: plan review dismissed."),
			},
		);
		this.#overlay = this.#ctx.ui.showOverlay(overlay, {
			anchor: "bottom-center",
			width: "100%",
			maxHeight: "100%",
			margin: 0,
			fullscreen: true,
		});
		this.#ctx.ui.setFocus(overlay);
		this.#ctx.ui.requestRender();
	}

	#schedule(generation: number, delayMs: number, run: () => void): void {
		this.#clearTimer();
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			if (generation === this.#generation) run();
		}, delayMs);
		this.#timer.unref?.();
	}

	#clearTimer(): void {
		if (!this.#timer) return;
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}
