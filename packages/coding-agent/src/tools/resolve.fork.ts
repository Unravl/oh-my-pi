/**
 * Local-fork resolution devices: `xd://council` (the active council run's submission — the raw
 * Markdown draft while Main plans, the raw JSON adjudication while Main adjudicates) and
 * `xd://triage` (the main agent's verdicts on a Plan Reviewer report, raw JSON). Wraps
 * the upstream resolution devices (`./resolve`) so the `xd://` router
 * (`internal-urls/xd-protocol.ts`) routes all of them through one surface.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { type Component, Text } from "@oh-my-pi/pi-tui";
import { code, md, span } from "@oh-my-pi/pi-tui/native/describe";
import { OwnerMemo } from "@oh-my-pi/pi-tui/native/memo";
import type { NativeNode } from "@oh-my-pi/pi-tui/native/node";
import { plainText } from "@oh-my-pi/pi-tui/native/spans";
import { replaceTabs, truncateToWidth } from "@oh-my-pi/pi-tui/render/render-utils";
import { renderStatusLine } from "@oh-my-pi/pi-tui/render/status-line";
import type { Theme } from "@oh-my-pi/pi-tui/theme";
import { resultText, toolHead } from "@oh-my-pi/pi-tui/tools/native-view";
import type { NativeToolView, RenderResultOptions } from "@oh-my-pi/pi-tui/tools/renderer";
import {
	isResolutionDeviceName as isUpstreamResolutionDeviceName,
	renderDeviceCallPreview,
	type ResolutionDeviceName as UpstreamResolutionDeviceName,
} from "@oh-my-pi/pi-tui/tools/resolve";
import { ToolError } from "@oh-my-pi/pi-tui/tools/tool-errors";
import { XD_URL_PREFIX } from "@oh-my-pi/pi-tui/tools/xd-url";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { PLAN_TRIAGE_DEVICE_NAME, PLAN_TRIAGE_DEVICE_PATH, recordPlanTriage } from "../plan-review/triage";
import type { ToolSession } from ".";
import {
	dispatchResolutionDevice as dispatchUpstreamResolutionDevice,
	resolutionDeviceUsage as upstreamResolutionDeviceUsage,
} from "./resolve";
import type { XdevDispatch } from "./xdev";

export const COUNCIL_DEVICE_NAME = "council";
export const COUNCIL_DEVICE_PATH = `${XD_URL_PREFIX}${COUNCIL_DEVICE_NAME}`;

export type ResolutionDeviceName =
	| UpstreamResolutionDeviceName
	| typeof COUNCIL_DEVICE_NAME
	| typeof PLAN_TRIAGE_DEVICE_NAME;

/**
 * Handler installed by a council run; `xd://council` dispatches the raw payload of whichever phase
 * is open to it — the Markdown draft while Main plans, the JSON adjudication while Main adjudicates.
 */
export type CouncilAdjudicationHandler = (payload: string) => Promise<AgentToolResult<unknown>>;

/** Whether an xd:// device name is one of the plain-text resolution devices (council and triage included). */
export function isResolutionDeviceName(name: string): name is ResolutionDeviceName {
	return name === COUNCIL_DEVICE_NAME || name === PLAN_TRIAGE_DEVICE_NAME || isUpstreamResolutionDeviceName(name);
}

/** One-line usage string returned by `read xd://<device>`. */
export function resolutionDeviceUsage(device: ResolutionDeviceName): string {
	if (device === COUNCIL_DEVICE_NAME) {
		return `Write to ${COUNCIL_DEVICE_PATH} as plain text for the active council run: while planning, your raw Markdown draft plan; while adjudicating in this session, the JSON adjudication.`;
	}
	if (device === PLAN_TRIAGE_DEVICE_NAME) {
		return `After a plan review, write {"findings":[{"id":"F1","verdict":"accepted"|"rejected","note":"…"}]} as plain text to ${PLAN_TRIAGE_DEVICE_PATH}, one entry per finding.`;
	}
	return upstreamResolutionDeviceUsage(device);
}

/**
 * `xd://council` → the raw submission, dispatched unchanged to the active council run's handler;
 * `xd://triage` → the JSON triage, recorded against the owning session's latest Plan Reviewer findings.
 */
export async function dispatchResolutionDevice(
	session: ToolSession,
	device: ResolutionDeviceName,
	text: string,
): Promise<{ result: AgentToolResult<unknown>; xdev: XdevDispatch }> {
	if (device === PLAN_TRIAGE_DEVICE_NAME) {
		// The owning AgentSession's live manager, not a snapshot: records follow session switches.
		const owner = session.getCouncilHost?.()?.session;
		if (!owner) throw new ToolError("No plan review is awaiting triage.");
		const result = await recordPlanTriage(owner.sessionManager, text);
		return { result, xdev: { tool: device, mode: "execute", args: { payload: text }, inner: result.details } };
	}
	if (device !== COUNCIL_DEVICE_NAME) return dispatchUpstreamResolutionDevice(session, device, text);
	const handler = session.peekCouncilHandler?.();
	if (!handler) throw new ToolError("No council run is awaiting a submission.");
	const result = await handler(text);
	return { result, xdev: { tool: device, mode: "execute", args: { payload: text }, inner: result.details } };
}

/** Collapsed body rows of a device payload preview. */
const PAYLOAD_PREVIEW_LINES = 8;
const PAYLOAD_GIST_CHARS = 72;

/**
 * The payload a device write carries: `payload` on a settled dispatch, else the raw text the `xd://`
 * decoder keeps as `__partialJson` (a Markdown draft never parses as JSON args).
 */
function devicePayload(args: Partial<{ payload: string; __partialJson: string }> | undefined): string {
	const raw = typeof args?.payload === "string" ? args.payload : args?.__partialJson;
	return typeof raw === "string" ? raw : "";
}

/**
 * One-line gist and preview body of a payload: a JSON submission (adjudication, triage) is summarised
 * by what it carries and previewed as pretty JSON; Markdown by its first line, previewed as Markdown.
 */
function describePayload(payload: string): { gist?: string; body?: NativeNode } {
	const trimmed = payload.trim();
	if (!trimmed) return {};
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return { gist: "JSON payload", body: code(plainText(trimmed), { lang: "json" }) };
		}
		const record = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
		const gist = Array.isArray(record.dispositions)
			? `adjudication · ${record.dispositions.length} disposition${record.dispositions.length === 1 ? "" : "s"}`
			: Array.isArray(record.findings)
				? `${record.findings.length} finding${record.findings.length === 1 ? "" : "s"}`
				: "JSON payload";
		return { gist, body: code(plainText(JSON.stringify(parsed, null, 2)), { lang: "json" }) };
	}
	const first = trimmed
		.split("\n", 1)[0]!
		.replace(/^#{1,6}\s+/, "")
		.trim();
	return {
		gist: truncateToWidth(replaceTabs(plainText(sanitizeText(first))), PAYLOAD_GIST_CHARS),
		body: md(replaceTabs(plainText(sanitizeText(trimmed)))),
	};
}

/** Inline transcript renderer for a raw-payload resolution device: call preview, then a one-line status. */
function createPayloadDeviceRenderer(title: string) {
	const callMemo = new OwnerMemo<NativeToolView>();
	const resultMemo = new OwnerMemo<NativeToolView>();
	return {
		renderCall(args: Partial<{ payload: string }>, _options: RenderResultOptions, uiTheme: Theme): Component {
			return renderDeviceCallPreview(title, args.payload, uiTheme);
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
						title,
						description: firstLine ? truncateToWidth(firstLine, 72) : undefined,
					},
					uiTheme,
				),
				0,
				0,
			);
		},

		/** Native call view: `<title>` plus the payload's gist, the payload as a collapsed preview. */
		describeCall(args: Partial<{ payload: string; __partialJson: string }>): NativeToolView {
			const payload = devicePayload(args);
			return callMemo.get(args, [payload], () => {
				const { gist, body } = describePayload(payload);
				return {
					head: toolHead(title, gist),
					inline: true,
					preview: { lines: PAYLOAD_PREVIEW_LINES },
					body: body ? [body] : undefined,
				};
			});
		},

		/** Native result view: success/error head with the result's first line over the payload preview. */
		describeResult(
			result: { content: Array<{ type: string; text?: string }>; isError?: boolean },
			_options: RenderResultOptions,
			args?: Partial<{ payload: string; __partialJson: string }>,
		): NativeToolView {
			const payload = devicePayload(args);
			return resultMemo.get(result.content, [result.isError, payload], () => {
				const firstLine = plainText(sanitizeText(resultText(result)))
					.trim()
					.split("\n", 1)[0];
				const { gist, body } = describePayload(payload);
				const tone = result.isError ? "error" : "success";
				return {
					head: toolHead(
						title,
						gist,
						firstLine
							? span(`— ${plainText(truncateToWidth(replaceTabs(firstLine), PAYLOAD_GIST_CHARS))}`, tone)
							: undefined,
					),
					tone: result.isError ? "error" : undefined,
					inline: true,
					preview: { lines: PAYLOAD_PREVIEW_LINES },
					body: body ? [body] : undefined,
				};
			});
		},

		inline: true,
		mergeCallAndResult: true,
	};
}

export const councilRenderer = createPayloadDeviceRenderer("Council");

export const planTriageRenderer = createPayloadDeviceRenderer("Plan triage");
