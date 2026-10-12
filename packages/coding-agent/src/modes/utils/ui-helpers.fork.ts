/**
 * Fork-local transcript cards (Council, Plan Reviewer) for {@link UiHelpers}. `ui-helpers.ts` keeps
 * only thin `FORK(council)` hooks that call into this module.
 */
import type { CouncilSummaryDelivery } from "../../council/coordinator";
import { COUNCIL_RUN_MESSAGE_TYPE, COUNCIL_SUMMARY_MESSAGE_TYPE } from "../../council/events";
import { createCouncilRunEventCard, createCouncilSummaryCard } from "../../modes/components/council-cards";
import {
	type CouncilRunEventComponent,
	type CouncilRunEventDetails,
	createCouncilRunStatsLoader,
} from "../../modes/components/council-run-message";
import {
	type CouncilSummaryComponent,
	type CouncilSummaryDetails,
	createCouncilSummaryManifestLoader,
} from "../../modes/components/council-summary";
import type { InteractiveModeContext } from "../../modes/types";
import { createPlanReviewFindingsCard, PLAN_REVIEW_FINDINGS_MESSAGE_TYPE } from "../../plan-review/card";
import type { CustomMessage } from "../../session/messages";

/** Council summary / run-event cards mounted in the transcript, plus live-only summary cards. */
export class CouncilTranscriptCards {
	readonly #cards = new Set<CouncilSummaryComponent | CouncilRunEventComponent>();
	/**
	 * Live-only council summary cards, keyed by run id.
	 *
	 * A council that settles while Main is streaming keeps `deliverAs: "nextTurn"` for its durable
	 * provider-context copy, which does not paint until that copy drains. This map holds the
	 * present-only card mounted in the meantime; when the durable copy finally arrives, the live
	 * card re-hydrates and the entry is retired — the durable copy's render stays suppressed for
	 * that one append (the live card's rows may already have committed to native scrollback), and
	 * any later rebuild replays the durable copy as a fresh component. A rebuild clears the map, so
	 * exactly one card is visible at every point. Entries are also dropped when the view leaves the
	 * session they were mounted for, since a detached card must never hijack a later durable copy.
	 */
	readonly #live = new Map<string, { component: CouncilSummaryComponent; sessionId: string | undefined }>();

	/** Invalidate detached council-card hydration before a non-preserving transcript rebuild. */
	dispose(): void {
		for (const component of this.#cards) component.dispose();
		this.#cards.clear();
		this.#live.clear();
	}

	/**
	 * Paint a council summary the coordinator delivered outside any render path.
	 *
	 * `sendCustomMessage` neither repaints on the idle append (`agent.appendMessage` emits nothing)
	 * nor on the streaming queue (the copy is held for the next turn), so without this the card is
	 * invisible until unrelated input forces a repaint.
	 */
	present(ctx: InteractiveModeContext, delivery: CouncilSummaryDelivery): void {
		if (!delivery.deferred) {
			if (ctx.initialChatRendered) ctx.rebuildChatFromMessages();
			return;
		}
		this.#dropStale(ctx);
		if (this.#live.has(delivery.runId)) return;
		const component = createCouncilSummaryCard(
			{
				role: "custom",
				customType: COUNCIL_SUMMARY_MESSAGE_TYPE,
				content: delivery.content,
				display: true,
				details: delivery.details,
				timestamp: Date.now(),
			},
			createCouncilSummaryManifestLoader(ctx.viewSession),
			() => ctx.ui.requestRender(),
			agentId => ctx.showAgentHub({ openAgentId: agentId }),
		);
		this.#live.set(delivery.runId, {
			component,
			sessionId: ctx.viewSession.sessionManager.getSessionId() ?? undefined,
		});
		this.#cards.add(component);
		ctx.present(component);
	}

	/** Render a displayed Council or Plan Reviewer custom message into the transcript; `false` for any other message. */
	render(ctx: InteractiveModeContext, message: { readonly customType: string }): boolean {
		if (message.customType === PLAN_REVIEW_FINDINGS_MESSAGE_TYPE) {
			// Undecodable details fall through to the generic custom-message renderer.
			const card = createPlanReviewFindingsCard(message as CustomMessage<unknown>);
			if (!card) return false;
			ctx.chatContainer.addChild(card);
			return true;
		}
		if (message.customType === COUNCIL_SUMMARY_MESSAGE_TYPE) {
			const summary = message as CustomMessage<CouncilSummaryDetails>;
			const runId = typeof summary.details?.runId === "string" ? summary.details.runId : undefined;
			this.#dropStale(ctx);
			// The live-only card for this run is already on screen; rendering the durable copy
			// beside it would double the card. Re-hydrate the live one instead so it reflects
			// the manifest as of now, and retire the map entry: the durable copy has arrived,
			// so the live card's present-only role is over and any later render of this
			// message builds a fresh component instead of re-hydrating a stale one.
			const live = runId ? this.#live.get(runId) : undefined;
			if (live) {
				live.component.hydrate();
				if (runId) this.#live.delete(runId);
				return true;
			}
			const component = createCouncilSummaryCard(
				summary,
				createCouncilSummaryManifestLoader(ctx.viewSession),
				() => ctx.ui.requestRender(),
				agentId => ctx.showAgentHub({ openAgentId: agentId }),
			);
			this.#cards.add(component);
			ctx.chatContainer.addChild(component);
			return true;
		}
		if (message.customType === COUNCIL_RUN_MESSAGE_TYPE) {
			const component = createCouncilRunEventCard(
				message as CustomMessage<CouncilRunEventDetails>,
				createCouncilRunStatsLoader(ctx.viewSession),
				() => ctx.ui.requestRender(),
			);
			this.#cards.add(component);
			ctx.chatContainer.addChild(component);
			return true;
		}
		return false;
	}

	/**
	 * Retire live-only cards bound to a session the view has left. The map is otherwise cleared by
	 * a transcript rebuild ({@link dispose}), but a session identity change that skips the rebuild
	 * would leave a detached card holding its run id — ready to hijack a durable copy that can
	 * never belong to it.
	 */
	#dropStale(ctx: InteractiveModeContext): void {
		const sessionId = ctx.viewSession.sessionManager.getSessionId() ?? undefined;
		for (const [runId, live] of this.#live) {
			if (live.sessionId === sessionId) continue;
			live.component.dispose();
			this.#cards.delete(live.component);
			this.#live.delete(runId);
		}
	}
}
