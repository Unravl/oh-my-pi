/**
 * Local-fork settings domains, spliced into the settings panel order by `./all-settings`
 * (`PLACED_DOMAINS`) so the upstream DOMAINS list stays untouched.
 */
import * as councilSettings from "../council/settings";
import * as evalSettings from "../eval/settings";
import * as goalsSettings from "../goals/settings";
import * as ircSettings from "../irc/settings";
import * as loadoutSettings from "../loadout/settings";
import * as planModeSettings from "../plan-mode/settings";
import * as planReviewSettings from "../plan-review/settings";
import type { AnySetting } from "./registry";

export const FORK_PLACED_DOMAINS: readonly { domain: Readonly<Record<string, unknown>>; before: AnySetting }[] = [
	// After the exec domain.
	{ domain: ircSettings, before: evalSettings.cfgEvalPy },
	// After the task domain.
	{ domain: councilSettings, before: planModeSettings.cfgPlanEnabled },
	{ domain: loadoutSettings, before: planModeSettings.cfgPlanEnabled },
	// After the plan-mode domain.
	{ domain: planReviewSettings, before: goalsSettings.cfgGoalEnabled },
];
