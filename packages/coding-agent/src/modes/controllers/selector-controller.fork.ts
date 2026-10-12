/**
 * Fork-local Council wiring for {@link SelectorController}. `selector-controller.ts` keeps only
 * thin `FORK(council)` hooks that call into this module.
 */
import type { CustomComponentFactory } from "@oh-my-pi/pi-tui/chat/chat-transcript-builder.fork";
import type { ModelHubCouncilCallbacks } from "@oh-my-pi/pi-tui/overlays/model-hub.fork";
import { cfgModelTags } from "../../config/model-settings";
import {
	cfgCouncilAdvisorAdjudicator,
	cfgCouncilAdvisorReviewers,
	cfgCouncilMembers,
	cfgCouncilRounds,
} from "../../council/settings";
import { createCouncilCard } from "../components/council-cards";
import { createCouncilRunStatsLoader } from "../components/council-run-message";
import { createCouncilSummaryManifestLoader } from "../components/council-summary";
import { createPlanReviewFindingsCard, PLAN_REVIEW_FINDINGS_MESSAGE_TYPE } from "../../plan-review/card";
import type { InteractiveModeContext } from "../types";

declare module "../types" {
	interface AgentHubOpenOptions {
		/** Open this agent's transcript viewer over the hub once it shows (inspect-only children read-only). */
		openAgentId?: string;
	}
}

/** Model-hub persistence callbacks for the Council roster, rounds, advisors, and role display names. */
export function councilModelHubCallbacks(ctx: InteractiveModeContext): ModelHubCouncilCallbacks {
	return {
		onCouncilRosterChange: members => {
			try {
				// Written through verbatim: a salvaged row may still carry the raw malformed `round`
				// the config has, and normalizing it here would silently repair a pin the user has
				// not fixed yet.
				cfgCouncilMembers.set(ctx.settings, members);
				const enabled = members.reduce((count, member) => count + (member.enabled ? 1 : 0), 0);
				ctx.showStatus(`Council roster: ${enabled}/${members.length} enabled`);
			} catch (error) {
				ctx.showError(error instanceof Error ? error.message : String(error));
			}
		},
		onCouncilRoundsChange: rounds => {
			try {
				cfgCouncilRounds.set(ctx.settings, rounds);
				ctx.showStatus(`Council review rounds: ${rounds}`);
			} catch (error) {
				ctx.showError(error instanceof Error ? error.message : String(error));
			}
		},
		onCouncilAdvisorChange: (scope, enabled) => {
			try {
				const setting = scope === "reviewers" ? cfgCouncilAdvisorReviewers : cfgCouncilAdvisorAdjudicator;
				setting.set(ctx.settings, enabled);
				ctx.showStatus(`Council ${scope} advisor: ${enabled ? "on" : "off"}`);
			} catch (error) {
				ctx.showError(error instanceof Error ? error.message : String(error));
			}
		},
		// Display names live in `modelTags` so the durable role id — and every
		// project-scoped `modelRoles` assignment keyed by it — stays valid.
		// Clearing the name drops the whole tag entry: this input is its only writer.
		onRoleDisplayNameChange: (role, name) => {
			try {
				const tags = { ...cfgModelTags.get(ctx.settings) };
				if (name === undefined) {
					if (!Object.hasOwn(tags, role)) return;
					delete tags[role];
				} else {
					tags[role] = { ...tags[role], name };
				}
				cfgModelTags.set(ctx.settings, tags);
				ctx.showStatus(name === undefined ? `${role} shown by its id` : `${role} shown as ${name}`);
			} catch (error) {
				ctx.showError(error instanceof Error ? error.message : String(error));
			}
		},
		// Flush before removing: the project key must not disappear until the
		// global roster replacing it is durably on disk. A failed flush throws,
		// leaving the project roster in place.
		onCouncilRosterProjectClear: async () => {
			await ctx.settings.flush();
			const removed = await ctx.settings.removeProjectSetting("council.members");
			ctx.showStatus(
				removed ? "Council roster moved to global config" : "No project-scoped council roster to remove",
			);
		},
	};
}

/**
 * Council summary / run-event cards and Plan Reviewer findings cards for transcripts rebuilt by the
 * agent hub (none for collab guests).
 */
export function councilCustomComponentFactory(ctx: InteractiveModeContext): CustomComponentFactory {
	return message => {
		if (ctx.collabGuest) return undefined;
		if (message.role === "custom" && message.customType === PLAN_REVIEW_FINDINGS_MESSAGE_TYPE) {
			return createPlanReviewFindingsCard(message);
		}
		return createCouncilCard(
			message,
			{
				summaryLoader: createCouncilSummaryManifestLoader(ctx.session),
				statsLoader: createCouncilRunStatsLoader(ctx.session),
			},
			() => ctx.ui.requestRender(),
		);
	};
}
