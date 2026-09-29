/**
 * Local-fork `xd://council` resolution device: the active council run's adjudication is
 * written here as raw JSON. Wraps the upstream resolution devices (`./resolve`) so the
 * `xd://` router (`internal-urls/xd-protocol.ts`) routes all four through one surface.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { type Component, Text } from "@oh-my-pi/pi-tui";
import { replaceTabs, truncateToWidth } from "@oh-my-pi/pi-tui/render/render-utils";
import { renderStatusLine } from "@oh-my-pi/pi-tui/render/status-line";
import type { Theme } from "@oh-my-pi/pi-tui/theme";
import type { RenderResultOptions } from "@oh-my-pi/pi-tui/tools/renderer";
import {
	isResolutionDeviceName as isUpstreamResolutionDeviceName,
	renderDeviceCallPreview,
	type ResolutionDeviceName as UpstreamResolutionDeviceName,
} from "@oh-my-pi/pi-tui/tools/resolve";
import { ToolError } from "@oh-my-pi/pi-tui/tools/tool-errors";
import { XD_URL_PREFIX } from "@oh-my-pi/pi-tui/tools/xd-url";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { ToolSession } from ".";
import {
	dispatchResolutionDevice as dispatchUpstreamResolutionDevice,
	resolutionDeviceUsage as upstreamResolutionDeviceUsage,
} from "./resolve";
import type { XdevDispatch } from "./xdev";

export const COUNCIL_DEVICE_NAME = "council";
export const COUNCIL_DEVICE_PATH = `${XD_URL_PREFIX}${COUNCIL_DEVICE_NAME}`;

export type ResolutionDeviceName = UpstreamResolutionDeviceName | typeof COUNCIL_DEVICE_NAME;

/** Handler installed by a council run; `xd://council` dispatches the raw JSON adjudication to it. */
export type CouncilAdjudicationHandler = (payload: string) => Promise<AgentToolResult<unknown>>;

/** Whether an xd:// device name is one of the plain-text resolution devices (council included). */
export function isResolutionDeviceName(name: string): name is ResolutionDeviceName {
	return name === COUNCIL_DEVICE_NAME || isUpstreamResolutionDeviceName(name);
}

/** One-line usage string returned by `read xd://<device>`. */
export function resolutionDeviceUsage(device: ResolutionDeviceName): string {
	if (device === COUNCIL_DEVICE_NAME) {
		return `Write the JSON adjudication as plain text to ${COUNCIL_DEVICE_PATH} for the active council run.`;
	}
	return upstreamResolutionDeviceUsage(device);
}

/** `xd://council` → the JSON adjudication, dispatched unchanged to the active council run's handler. */
export async function dispatchResolutionDevice(
	session: ToolSession,
	device: ResolutionDeviceName,
	text: string,
): Promise<{ result: AgentToolResult<unknown>; xdev: XdevDispatch }> {
	if (device !== COUNCIL_DEVICE_NAME) return dispatchUpstreamResolutionDevice(session, device, text);
	const handler = session.peekCouncilHandler?.();
	if (!handler) throw new ToolError("No council run is awaiting adjudication.");
	const result = await handler(text);
	return { result, xdev: { tool: device, mode: "execute", args: { payload: text }, inner: result.details } };
}

export const councilRenderer = {
	renderCall(args: Partial<{ payload: string }>, _options: RenderResultOptions, uiTheme: Theme): Component {
		return renderDeviceCallPreview("Council", args.payload, uiTheme);
	},

	renderResult(
		result: { content: Array<{ type: string; text?: string }>; isError?: boolean },
		_options: RenderResultOptions,
		uiTheme: Theme,
	): Component {
		const output = replaceTabs(sanitizeText(result.content.find(item => item.type === "text")?.text ?? ""));
		const firstLine = output.trim().split("\n")[0];
		return new Text(
			renderStatusLine(
				{
					icon: result.isError ? "error" : "success",
					title: "Council",
					description: firstLine ? truncateToWidth(firstLine, 72) : undefined,
				},
				uiTheme,
			),
			0,
			0,
		);
	},

	inline: true,
	mergeCallAndResult: true,
};
