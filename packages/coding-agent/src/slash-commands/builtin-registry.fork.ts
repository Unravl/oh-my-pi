/**
 * Local-fork slash-command registry extensions for `./builtin-registry`: the `/council` command
 * family, composed inline hints, and the council runtime callbacks of the TUI `handle` adapter.
 */
import type { CouncilDemoScenario } from "../council/demo";
import type { InteractiveModeContext } from "../modes/types";
import { buildStaticInlineHint } from "./builtin-completions";
import type { ForkSlashCommandRuntime } from "./types.fork";

export { BUILTIN_COUNCIL_SLASH_COMMANDS } from "./builtin-council";

type InlineHint = (argumentText: string) => string | null;

/**
 * A command may carry both subcommands and a static hint: the subcommand hint owns every prefix that
 * names a subcommand and returns `null` for the empty/no-match case, which is exactly where a
 * bare-argument command like `/council <task>` needs its static hint. Composition, not preference.
 */
export function withStaticInlineHint(subcommandHint: InlineHint, inlineHint: string | undefined): InlineHint {
	if (!inlineHint) return subcommandHint;
	const staticHint = buildStaticInlineHint(inlineHint);
	return argumentText => subcommandHint(argumentText) ?? staticHint(argumentText);
}

/** Council callbacks and flags for the TUI adaptation of a text-mode `handle`. */
export function tuiCouncilRuntime(ctx: InteractiveModeContext): ForkSlashCommandRuntime {
	const council = ctx.councilController;
	return {
		openCouncilConfig: () => ctx.showModelSelector({ section: "council" }),
		holdTurn: task => {
			void task.catch(() => undefined);
		},
		councilConversational: true,
		...(council ? { playCouncilDemo: (scenario: CouncilDemoScenario) => council.playDemo(scenario) } : {}),
	};
}
