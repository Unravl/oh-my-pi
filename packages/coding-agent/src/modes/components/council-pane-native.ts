/**
 * Tern Surface Protocol view of the live Council pane: one dock `card` (role `omp.council.pane`)
 * holding a head row, a reviewer progress row and one `agent` node per pane row. The ANSI frame in
 * `council-pane.ts` stays the terminal-agnostic rendering; this module only describes.
 *
 * Compaction is content-driven, not a body clamp: the compact card lists only the members still
 * worth watching (anything not `succeeded`) and folds the finished ones into the progress label;
 * `Show all` (or the expand key) lists every member plus the warnings.
 */
import {
	card,
	col,
	EMPTY_NODE,
	elapsed,
	kbd,
	keyed,
	node,
	span,
	text,
	withHidden,
} from "@oh-my-pi/pi-tui/native/describe";
import type { DescribeContext, NativeChild, NativeNode } from "@oh-my-pi/pi-tui/native/node";
import {
	PREVIEW_LIMITS,
	previewLine,
	replaceTabs,
	shortenEmbeddedPaths,
	TRUNCATE_LENGTHS,
} from "@oh-my-pi/pi-tui/render/render-utils";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { TspAgentProps } from "@oh-my-pi/pi-wire";
import {
	COUNCIL_NATIVE_ROLE,
	type CouncilNativeBadge,
	councilAgentStatus,
	councilCardStatus,
	councilEffortToken,
	councilRoleBadges,
	councilStateBadge,
	councilStateTone,
	councilUsageStats,
	councilUsageText,
} from "./council-native";
import type { CouncilPaneRowSnapshot, CouncilPaneRowStatus, CouncilPaneSnapshot } from "./council-pane";

/** Click action of the head's Cancel control; the pane routes it to `CouncilController.cancelCouncilRun`. */
export const COUNCIL_PANE_CANCEL_ACTION = "council.cancel";
/** Click action of a member row with a child transcript; the pane opens it in the agent hub. */
export const COUNCIL_PANE_OPEN_ACTION = "council.open";
/** Click action of the head's `Show all` / `Compact` control; flips the pane's shared expanded flag. */
export const COUNCIL_PANE_TOGGLE_ACTION = "council.toggle";

/** Everything besides the snapshot a native pane frame depends on. */
export interface CouncilPaneNativeView {
	/** The pane's expanded flag, shared with Ctrl+O and the ANSI frame. */
	expanded: boolean;
	/** Per-member disclosure the user toggled on an `agent` node; absent rows follow `expanded`. */
	memberCollapsed: ReadonlyMap<string, boolean>;
	/** Key id bound to `app.tools.expand`, drawn as the toggle control's keycap. */
	expandKey: string;
	/** Wall clock at describe time; only the terminal-clocked `elapsed` origin reads it. */
	nowMs: number;
}

/** Rows whose child has finished, whatever the outcome. */
const SETTLED: Record<CouncilPaneRowStatus, boolean> = {
	queued: false,
	waiting: false,
	running: false,
	retry: false,
	succeeded: true,
	failed: true,
	interrupted: true,
};

/** Fixed head labels never shrink or wrap; the grow spacer absorbs the slack instead. */
const FIXED = { shrink: 0, wrap: "none" } as const;

/** Model/user-sourced text as one sanitized, tab-free, home-shortened line. */
function line(value: string | undefined, width: number = TRUNCATE_LENGTHS.CONTENT): string {
	if (!value) return "";
	return previewLine(shortenEmbeddedPaths(replaceTabs(sanitizeText(value))), width);
}

function rowKind(row: CouncilPaneRowSnapshot): "planner" | "reviewer" | "adjudicator" {
	return row.key === "planner" ? "planner" : row.key === "adjudicator" ? "adjudicator" : "reviewer";
}

/** While cancelling, every unsettled child is being torn down; same projection as the ANSI pane. */
function cancellationView(snapshot: CouncilPaneSnapshot): readonly CouncilPaneRowSnapshot[] {
	if (snapshot.state !== "cancelling") return snapshot.rows;
	return snapshot.rows.map((row): CouncilPaneRowSnapshot =>
		SETTLED[row.status] ? row : { ...row, status: "interrupted" },
	);
}

function describeHead(snapshot: CouncilPaneSnapshot, view: CouncilPaneNativeView): NativeNode {
	const state = councilStateBadge(snapshot.state);
	const children: NativeChild[] = [
		node("icon", { name: "users", shrink: 0 }, undefined, "icon"),
		keyed(text([span("Council", "strong")], { ...FIXED, role: `${COUNCIL_NATIVE_ROLE}.title` }), "title"),
		{ ...state, p: { ...state.p, shrink: 0 }, key: "state" } as NativeNode,
	];
	if (snapshot.totalRounds > 0) {
		children.push(
			keyed(text([span(`Round ${Math.max(0, snapshot.round)}/${snapshot.totalRounds}`, "muted")], FIXED), "round"),
		);
	}
	const startedAt = snapshot.startedAt ? Date.parse(snapshot.startedAt) : Number.NaN;
	if (Number.isFinite(startedAt)) {
		const clock = elapsed(Math.max(0, view.nowMs - startedAt));
		children.push({ ...clock, p: { ...clock.p, shrink: 0 }, key: "elapsed" } as NativeNode);
	}
	children.push(node("row", { grow: 1 }, undefined, "fill"));
	const warnings = snapshot.warnings?.length ?? 0;
	if (warnings > 0 && !view.expanded) {
		children.push(
			node(
				"badge",
				{ text: `${warnings} ${warnings === 1 ? "warning" : "warnings"}`, tone: "warning", shrink: 0 },
				undefined,
				"warnings",
			),
		);
	}
	const toggleLabel = view.expanded ? "Compact" : "Show all";
	children.push(
		node(
			"row",
			{
				role: `${COUNCIL_NATIVE_ROLE}.toggle`,
				gap: "xs",
				align: "center",
				shrink: 0,
				title: `${toggleLabel}  ${view.expandKey}`,
				actions: { click: COUNCIL_PANE_TOGGLE_ACTION },
			},
			[kbd(view.expandKey), text(toggleLabel, FIXED)],
			"toggle",
		),
	);
	// Same stop control as the dock's working row; hidden (not dropped) while the run already
	// cancels, so its wire id survives a cancellation that is refused and the run carries on.
	children.push(
		withHidden(
			node(
				"row",
				{
					role: `${COUNCIL_NATIVE_ROLE}.cancel`,
					gap: "xs",
					align: "center",
					shrink: 0,
					title: "Cancel council run  esc",
					actions: { click: COUNCIL_PANE_CANCEL_ACTION },
				},
				[kbd("esc"), text("Cancel", FIXED)],
				"cancel",
			),
			snapshot.state === "cancelling",
		),
	);
	return node("row", { role: `${COUNCIL_NATIVE_ROLE}.head`, gap: "sm", align: "center" }, children, "head");
}

/**
 * Reviewer progress, then the run's spend on the right. Counts the real statuses, not the
 * cancelling projection, so a cancel in flight does not report its children settled early.
 * `hiddenDone` is how many finished members the compact card folded away.
 */
function describeProgress(
	snapshot: CouncilPaneSnapshot,
	hiddenDone: number,
	cx: DescribeContext,
): NativeNode | undefined {
	const reviewers = snapshot.rows.filter(row => rowKind(row) === "reviewer");
	const usage = councilUsageText(snapshot.usage);
	if (reviewers.length === 0 && !usage && hiddenDone === 0) return undefined;
	const settled = reviewers.filter(row => SETTLED[row.status]).length;
	const parts: string[] = [];
	if (reviewers.length > 0) {
		parts.push(`${settled}/${reviewers.length} ${reviewers.length === 1 ? "reviewer" : "reviewers"}`);
	}
	if (hiddenDone > 0) parts.push(`${hiddenDone} done`);
	const label = parts.join(" · ");
	const children: NativeChild[] = [];
	if (reviewers.length > 0 && cx.supports("progress")) {
		children.push(
			node(
				"progress",
				{ value: settled / reviewers.length, label, grow: 1, role: `${COUNCIL_NATIVE_ROLE}.progress` },
				undefined,
				"bar",
			),
		);
	} else if (label) {
		children.push(keyed(text([span(label, "muted")], { grow: 1, wrap: "none", truncate: "end" }), "bar"));
	} else {
		children.push(node("row", { grow: 1 }, undefined, "fill"));
	}
	if (usage) {
		children.push(
			keyed(
				text([span(usage, "dim")], {
					wrap: "none",
					truncate: "end",
					shrink: 1,
					role: `${COUNCIL_NATIVE_ROLE}.usage`,
				}),
				"usage",
			),
		);
	}
	return node("row", { role: `${COUNCIL_NATIVE_ROLE}.progress`, gap: "md", align: "center" }, children, "progress");
}

function rowBadges(row: CouncilPaneRowSnapshot): CouncilNativeBadge[] | undefined {
	const badges = [...(councilRoleBadges(row) ?? [])];
	if (row.attempts > 1) badges.push({ text: `attempt ${Math.trunc(row.attempts)}`, tone: "warning" });
	if (row.status === "retry") badges.push({ text: "retrying", tone: "warning" });
	return badges.length > 0 ? badges : undefined;
}

function describeRowChildren(row: CouncilPaneRowSnapshot, open: boolean): NativeNode[] {
	const children: NativeNode[] = [];
	// The task line already carries the error at line width; repeat it only when that cut it short.
	const error = line(row.error, TRUNCATE_LENGTHS.RECAP);
	if (error && error !== line(row.error)) {
		children.push(
			keyed(text([span(error, "error")], { wrap: "word", role: "omp.tool.error", tone: "error" }), "error"),
		);
	}
	if (open) {
		const output = (row.recentOutput ?? [])
			.slice(-PREVIEW_LIMITS.OUTPUT_EXPANDED)
			.map(entry => line(entry, TRUNCATE_LENGTHS.LINE))
			.filter(entry => entry.length > 0);
		if (output.length > 0) {
			children.push(
				keyed(
					col(
						output.map((entry, index) =>
							keyed(text([span(entry, "muted")], { truncate: "end", lines: 1 }), `o${index}`),
						),
						{ role: `${COUNCIL_NATIVE_ROLE}.output` },
					),
					"output",
				),
			);
		}
	}
	return children;
}

function describeAgentRow(row: CouncilPaneRowSnapshot, view: CouncilPaneNativeView): NativeNode {
	const open = !(view.memberCollapsed.get(row.key) ?? !view.expanded);
	const running = row.status === "running" || row.status === "retry";
	const error = line(row.error);
	const tool =
		running && row.currentTool
			? { name: line(row.currentTool, TRUNCATE_LENGTHS.SHORT), intent: line(row.currentToolArgs) || undefined }
			: null;
	const props: TspAgentProps & { role: string; actions?: { click: string } } = {
		role: `${COUNCIL_NATIVE_ROLE}.member`,
		name: line(row.label, TRUNCATE_LENGTHS.TITLE) || "member",
		agent: rowKind(row),
		// A failure reason outranks the last intent, so a collapsed member still says why it went red.
		task: error ? [span(error, "error")] : line(row.lastIntent) || undefined,
		status: councilAgentStatus(row.status),
		model: line(row.model, TRUNCATE_LENGTHS.LINE) || undefined,
		thinking: councilEffortToken(row.effort),
		tool,
		stats: councilUsageStats(row),
		badges: rowBadges(row),
		collapsible: true,
		collapsed: !open,
	};
	if (row.agentId) props.actions = { click: COUNCIL_PANE_OPEN_ACTION };
	return node("agent", props, describeRowChildren(row, open), row.key);
}

/** Compact member line for terminals without the `agent` kind. */
function describeFallbackRow(row: CouncilPaneRowSnapshot): NativeNode {
	const status = councilAgentStatus(row.status);
	const tone =
		status === "failed" ? "error" : status === "done" ? "success" : status === "running" ? "accent" : undefined;
	const detail = line(row.error) || line(row.lastIntent);
	const usage = councilUsageText(row);
	return node(
		"row",
		{
			role: `${COUNCIL_NATIVE_ROLE}.member`,
			gap: "sm",
			align: "baseline",
			actions: row.agentId ? { click: COUNCIL_PANE_OPEN_ACTION } : undefined,
		},
		[
			node("badge", { text: row.status, tone, shrink: 0 }, undefined, "status"),
			keyed(text([span(line(row.label, TRUNCATE_LENGTHS.TITLE) || "member", "strong")], FIXED), "label"),
			keyed(text([span(line(row.model, TRUNCATE_LENGTHS.LINE), "muted")], { truncate: "middle" }), "model"),
			...(detail
				? [keyed(text([span(detail, row.error ? "error" : "dim")], { truncate: "end", grow: 1 }), "detail")]
				: []),
			...(usage ? [keyed(text([span(usage, "dim")], { wrap: "none" }), "usage")] : []),
		],
		row.key,
	);
}

function describeWarnings(snapshot: CouncilPaneSnapshot): NativeNode | undefined {
	const warnings = (snapshot.warnings ?? []).map(warning => line(warning)).filter(warning => warning.length > 0);
	if (warnings.length === 0) return undefined;
	return node(
		"col",
		{ role: `${COUNCIL_NATIVE_ROLE}.warnings`, tone: "warning" },
		warnings.map((warning, index) => keyed(text([span(warning, "warning")], { wrap: "word" }), `w${index}`)),
		"warnings",
	);
}

/** The pane's native tree; a mounted hidden node while no non-terminal run is on screen. */
export function describeCouncilPane(
	snapshot: CouncilPaneSnapshot | undefined,
	view: CouncilPaneNativeView,
	cx: DescribeContext,
): NativeNode {
	if (!snapshot || snapshot.terminal) return EMPTY_NODE;
	const rows = cancellationView(snapshot);
	const shown = view.expanded ? rows : rows.filter(row => row.status !== "succeeded");
	const agents = cx.supports("agent");
	const children: NativeChild[] = [describeHead(snapshot, view)];
	const progress = describeProgress(snapshot, rows.length - shown.length, cx);
	if (progress) children.push(progress);
	for (const member of shown) {
		children.push(agents ? describeAgentRow(member, view) : describeFallbackRow(member));
	}
	if (view.expanded) {
		const warnings = describeWarnings(snapshot);
		if (warnings) children.push(warnings);
	}
	return card(
		{
			role: `${COUNCIL_NATIVE_ROLE}.pane`,
			tone: councilStateTone(snapshot.state),
			status: councilCardStatus(snapshot.state),
		},
		children,
	);
}

/** The member row an agent-node event keypath (`member:0:security`, or nested) points at. */
export function councilPaneRowForKey(
	snapshot: CouncilPaneSnapshot | undefined,
	key: string,
): CouncilPaneRowSnapshot | undefined {
	return snapshot?.rows.find(row => key === row.key || key.endsWith(`/${row.key}`));
}
