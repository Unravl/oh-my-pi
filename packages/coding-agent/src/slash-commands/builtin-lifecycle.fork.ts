/**
 * Local-fork `/move` guard for `./builtin-lifecycle`: a session cannot move while a council run is
 * setting up or executing.
 */
import type { Settings } from "../config/settings";
import { getCouncilCoordinator } from "../council/coordinator";
import type { InteractiveModeContext } from "../modes/types";
import type { AgentSession } from "../session/agent-session";
import type { SessionManager } from "../session/session-manager";
import { councilMoveBlockMessage } from "./helpers/council";

/** Why `/move` is refused while a council run is live, or `undefined` when it may proceed. */
export function councilMoveBlock(
	session: AgentSession,
	sessionManager: SessionManager,
	settings: Settings,
): string | undefined {
	return councilMoveBlockMessage(
		getCouncilCoordinator({
			session,
			toolSession: session.getToolSession(),
			sessionManager,
			settings,
			modelRegistry: session.modelRegistry,
		}),
	);
}

/** TUI `/move`: report a council block and clear the editor; true when the move is refused. */
export function blockTuiMoveForCouncil(ctx: InteractiveModeContext): boolean {
	const councilBlock = councilMoveBlock(ctx.session, ctx.sessionManager, ctx.settings);
	if (!councilBlock) return false;
	ctx.showError(councilBlock);
	ctx.editor.setText("");
	return true;
}
