/**
 * Local-fork tool registry extensions for `./index`: the `convene` council tool, the
 * council fields on {@link ToolSession}, and the `xd://council` / `xd://triage` transcript renderers.
 */
import { toolRenderers } from "@oh-my-pi/pi-tui/tools";
import { setXdevRendererLookup } from "@oh-my-pi/pi-tui/tools/xdev";
import type { CouncilCoordinatorHost } from "../council/coordinator";
import { cfgCouncilTool } from "../council/settings";
import { PLAN_TRIAGE_DEVICE_NAME } from "../plan-review/triage";
import type { ToolSession } from "./index";
import {
	COUNCIL_DEVICE_NAME,
	type CouncilAdjudicationHandler,
	councilRenderer,
	planTriageRenderer,
} from "./resolve.fork";

declare module "./index" {
	interface ToolSession {
		/** Peek the submission handler (planning draft or adjudication) installed by the active council run. */
		peekCouncilHandler?(): CouncilAdjudicationHandler | undefined;
		/** Register or clear the active council run's submission handler. */
		setCouncilHandler?(handler: CouncilAdjudicationHandler | null): void;
		/**
		 * Live surfaces the `convene` tool needs and a ToolSession cannot supply on its own: the owning
		 * `AgentSession` and its full `SessionManager`. Absent before the session finishes constructing,
		 * and in any host that never builds one.
		 */
		getCouncilHost?(): CouncilCoordinatorHost | undefined;
	}
}

export { ConveneTool } from "./convene";

/**
 * Availability of the `convene` tool in the built-in tool plan. It is advertised to subagents too: a
 * child may `consult` the reviewers even though `plan` refuses below the main session. A restricted
 * council child never gets it — its own five-tool slate omits `convene`, which is what stops a
 * reviewer convening the council that spawned it.
 */
export function isConveneToolAllowed(session: ToolSession): boolean {
	return cfgCouncilTool.get(session.settings) && session.restrictToolNames !== true;
}

// The council submission (`xd://council`) and plan triage (`xd://triage`) devices render through
// renderers that live here, not in @oh-my-pi/pi-tui. Chain them onto the tui renderer registry after
// that module has installed its own lookup — importing `toolRenderers` guarantees the tui module (and
// its lookup) evaluated first.
setXdevRendererLookup(name => {
	if (name === COUNCIL_DEVICE_NAME) return councilRenderer;
	if (name === PLAN_TRIAGE_DEVICE_NAME) return planTriageRenderer;
	return toolRenderers[name];
});
