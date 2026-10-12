import { type } from "@oh-my-pi/omptype";
import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import type {
	NativeToolView,
	RenderResultContextOptions,
	RenderResultOptions,
	ToolRenderResult,
} from "@oh-my-pi/pi-tui/tools/renderer";
import { prompt, sanitizeText } from "@oh-my-pi/pi-utils";
import { councilRoleLabel } from "../config/model-roles.fork";
import { type CouncilConsultResult, runCouncilConsult } from "../council/consult";
import type { CouncilConsultPlan } from "../council/preflight";
import { formatCouncilKickoff, getCouncilCoordinator } from "../council/coordinator";
import { COUNCIL_PLAN_HEADINGS } from "../council/schema";
import { type CouncilManifest, isCouncilTerminalState } from "../council/state";
import { resolveLocalUrlToPath } from "../internal-urls";
import { cfgCouncilAutonomous, cfgCouncilTool } from "../council/settings";
import conveneDescription from "../prompts/tools/convene.md" with { type: "text" };
import type { ToolSession } from ".";
import { describeConveneToolCall, describeConveneToolResult } from "./convene-native";
import {
	applyConsultProgress,
	type ConveneMemberDetails,
	consultMembers,
	conveneWatchedRound,
	kickoffMembers,
	settleConsultMembers,
	snapshotMembers,
	snapshotShape,
} from "./convene-progress";

const conveneSchema = type({
	action: type('"plan" | "consult"').describe(
		"consult: reviewers answer in parallel. plan: full adjudicated council run",
	),
	task: type("string").describe(
		"The question to put to the reviewers (`consult`) or the planning task (`plan`). State the decision, the constraint, and the files already in play.",
	),
	"draft?": type("string").describe(
		`Your complete Markdown draft plan; required for \`plan\`, rejected for \`consult\`. Use exactly these five H2 headings, in order: ${COUNCIL_PLAN_HEADINGS.map(heading => `## ${heading}`).join(", ")}.`,
	),
});

export type ConveneToolParams = typeof conveneSchema.infer;

export interface ConveneToolDetails {
	action: ConveneToolParams["action"];
	/** Present for `plan`, which is the only action that mints a durable run. */
	runId?: string;
	state?: string;
	/** Reviewers that answered, of those launched. */
	answered?: number;
	launched?: number;
	warnings?: string[];
	cost?: number;
	/**
	 * Structured per-child progress for native surfaces: consult reviewers, or a plan run's watched
	 * round plus its delegated adjudicator. Never model-facing; the text content is.
	 */
	members?: ConveneMemberDetails[];
	/** Plan: the whole reviewer roster, across rounds; `members` holds only the watched round. */
	reviewers?: number;
	/** Plan: the round the members belong to, of `totalRounds`. */
	round?: number;
	totalRounds?: number;
	usage?: { requests: number; tokens: number; cost: number };
	/** Plan: the brief's `local://` URL and, when resolvable, its on-disk path. */
	planUrl?: string;
	planFile?: string;
	/** Plan: offset in the result text where the plan body starts, after the header. */
	planStart?: number;
}

/**
 * Cap on what one action contributes to the caller's context.
 *
 * A consult reply is already bounded by `COUNCIL_CONSULT_ANSWER_CHAR_LIMIT` per reviewer, but an
 * adjudicated plan may be up to `COUNCIL_PLAN_CHAR_LIMIT` (200k) — enough to displace the
 * conversation that asked for it. The plan is durable at its `local://` path either way, so the
 * truncation notice points there rather than silently dropping the tail.
 */
const COUNCIL_TOOL_PLAN_CHAR_LIMIT = 60_000;

/**
 * Aggregate cap on what one consult contributes to the caller's context.
 *
 * A consult reply is bounded per reviewer by `COUNCIL_CONSULT_ANSWER_CHAR_LIMIT`, but the roster
 * itself is the multiplier: dozens of reviewers each at the cap would displace the conversation
 * that asked the question. Unlike a plan, a consult is not durable at a single path — each
 * reviewer's full transcript is reachable through its own `history://<agentId>` — so the
 * truncation notice points at the per-reviewer transcripts instead of one file.
 */
const COUNCIL_TOOL_CONSULT_CHAR_LIMIT = 60_000;

/** Cadence for a plan run's live member stats; state and row-status changes are sent at once. */
const PLAN_PROGRESS_INTERVAL_MS = 1_000;

function formatUsage(usage: { requests: number; tokens: number; cost: number }): string {
	return `${usage.requests} requests, ${usage.tokens} tokens, $${usage.cost.toFixed(4)}`;
}

function formatConsult(result: CouncilConsultResult): string {
	const answered = result.replies.filter(reply => reply.answer !== undefined);
	const lines = [
		`${answered.length} of ${result.replies.length} council reviewers answered in ${Math.round(result.durationMs / 1000)}s (${formatUsage(result.usage)}).`,
		"Reviewers answered independently and did not see each other's replies; reconcile the disagreement yourself. They are read-only, so nothing below is verified.",
	];
	for (const reply of result.replies) {
		lines.push("", `## ${reply.label} — ${reply.model}`, `Transcript: history://${reply.agentId}`, "");
		lines.push(reply.answer === undefined ? `Did not answer: ${reply.failure}` : sanitizeText(reply.answer));
	}
	if (result.warnings.length > 0) {
		lines.push("", "## Warnings", ...result.warnings.map(warning => `- ${sanitizeText(warning)}`));
	}
	const body = lines.join("\n");
	// The roster is the multiplier a per-answer cap cannot bound: sixty reviewers at the answer cap
	// would overwhelm the context that asked the question. A consult has no single durable artifact
	// — the aggregate lives only here — so the notice hands back the per-reviewer transcripts
	// instead of a `local://` path.
	if (body.length <= COUNCIL_TOOL_CONSULT_CHAR_LIMIT) return body;
	const transcripts = result.replies.map(reply => `history://${reply.agentId}`).join(", ");
	return (
		`${body.slice(0, COUNCIL_TOOL_CONSULT_CHAR_LIMIT)}\n\n` +
		`[truncated at ${COUNCIL_TOOL_CONSULT_CHAR_LIMIT} of ${body.length} characters — full reviewer transcripts: ${transcripts}]`
	);
}

export class ConveneTool implements AgentTool<typeof conveneSchema, ConveneToolDetails> {
	readonly name = "convene";
	readonly approval = "read" as const;
	readonly label = "Council";
	/**
	 * Whether the operator pre-authorized convening. Off, the model owes the user a cost estimate
	 * before spending; on, it decides for itself and reports the spend afterward. Rendered per
	 * session rather than baked in, because this description is the only thing that carries the
	 * authorization to the model.
	 */
	get description(): string {
		return prompt.render(conveneDescription, {
			autonomous: cfgCouncilAutonomous.get(this.session.settings),
		});
	}
	readonly parameters = conveneSchema;
	readonly strict = true;
	readonly loadMode = "discoverable";
	readonly summary = "Ask the configured model council a question, or have it produce an adjudicated plan";

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): ConveneTool | null {
		return cfgCouncilTool.get(session.settings) ? new ConveneTool(session) : null;
	}

	/** Native (TSP) card: the `Council` head while arguments stream. ANSI keeps the default card. */
	describeCall(args: Partial<ConveneToolParams>, options: RenderResultOptions): NativeToolView {
		return describeConveneToolCall(args, options);
	}

	/** Native (TSP) card: live member rows, then settled consult answers or the adjudicated plan. */
	describeResult(
		result: ToolRenderResult<ConveneToolDetails>,
		options: RenderResultContextOptions,
		args?: Partial<ConveneToolParams>,
	): NativeToolView {
		return describeConveneToolResult(result, options, args);
	}

	/** The result view carries the head, so the call view is not drawn above it. */
	readonly mergeCallAndResult = true;

	async execute(
		_id: string,
		params: ConveneToolParams,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<ConveneToolDetails>,
	): Promise<AgentToolResult<ConveneToolDetails>> {
		const host = this.session.getCouncilHost?.();
		if (!host) {
			throw new Error(
				"The council is unavailable in this session: it needs a live agent session and model registry.",
			);
		}
		if (params.action === "consult") {
			if (params.draft !== undefined) {
				throw new Error(
					'`draft` is only for `action: "plan"`. A consult puts `task` to the reviewers as a question; put anything they should read into `task`, or run `plan` to have the council review your draft.',
				);
			}
			// Progress coalesces to a cadence, not a flood: reviewers emit frequent ticks, and the
			// tool-result stream renders every onUpdate, so a per-tick line would outshout the task.
			const PROGRESS_INTERVAL_MS = 2_000;
			let lastProgressAt = 0;
			// Kickoff details survive the whole consult in this closure, so the terminal emit — the
			// `finally` below — can report answered/launched even on a throw path, where the tool
			// error alone would otherwise leave the kickoff card dangling mid-flight.
			let launched = 0;
			let answered = 0;
			let consultPlan: CouncilConsultPlan | undefined;
			// Native rows ride the same updates; a row's status change re-sends the last progress line
			// at once rather than waiting out the text cadence, so the model-facing text is unchanged.
			let members: ConveneMemberDetails[] = [];
			let progressText = "";
			try {
				const result = await runCouncilConsult(host, params.task, {
					signal,
					onKickoff: plan => {
						lastProgressAt = 0;
						consultPlan = plan;
						launched = plan.members.length;
						members = consultMembers(plan);
						progressText = `Consulting ${plan.members.length} council reviewers: ${plan.members
							.map(member => `${councilRoleLabel(member.role)}=${member.model.provider}/${member.model.id}`)
							.join(", ")}.`;
						onUpdate?.({
							content: [{ type: "text", text: progressText }],
							details: { action: "consult", launched: plan.members.length, members },
						});
					},
					onProgress: (index, progress) => {
						const now = Date.now();
						const previous = members[index];
						if (previous) members = members.with(index, applyConsultProgress(previous, progress, now));
						if (now - lastProgressAt < PROGRESS_INTERVAL_MS) {
							if (previous && members[index]?.status !== previous.status) {
								onUpdate?.({
									content: [{ type: "text", text: progressText }],
									details: { action: "consult", launched, members },
								});
							}
							return;
						}
						lastProgressAt = now;
						const doing = progress.currentTool
							? `${progress.currentTool}${progress.currentToolArgs ? ` ${progress.currentToolArgs}` : ""}`
							: (progress.lastIntent ?? "working");
						const memberRole = councilRoleLabel(consultPlan?.members[index]?.role ?? "");
						progressText = `Consult in progress: ${memberRole} ${progress.status} — ${doing.slice(0, 200)}`;
						onUpdate?.({
							content: [{ type: "text", text: progressText }],
							details: { action: "consult", launched, members },
						});
					},
				});
				answered = result.replies.filter(reply => reply.answer !== undefined).length;
				launched = result.replies.length;
				members = settleConsultMembers(members, result.replies, Date.now());
				return {
					content: [{ type: "text", text: formatConsult(result) }],
					details: {
						action: "consult",
						answered,
						launched,
						warnings: result.warnings,
						cost: result.usage.cost,
						usage: result.usage,
						members,
					},
				};
			} finally {
				onUpdate?.({
					content: [
						{
							type: "text",
							text:
								answered > 0
									? `Consult settled: ${answered} of ${launched} reviewers answered.`
									: `Consult settled without answers (${launched} reviewer(s) launched) — the tool result carries the failure.`,
						},
					],
					details: { action: "consult", answered: answered > 0 ? answered : undefined, launched, members },
				});
			}
		}

		// A full run is durable, session-scoped, and singleton: it binds a coordinator to the session,
		// occupies the one-run-per-session slot, and drives the operator's Council pane. A child
		// session owns none of that — its coordinator would be invisible to the pane, its artifacts
		// would be keyed to a session id `/council resume` cannot reach, and a fan-out of subagents
		// could each convene a full roster. Consulting is the affordance children get.
		if ((this.session.taskDepth ?? 0) > 0) {
			throw new Error(
				'`convene` with `action: "plan"` runs only in the main session. Use `action: "consult"` here, or ask the main agent to convene the full council.',
			);
		}
		// The caller is the planner: it drafts before convening, so a missing draft is refused here,
		// before the coordinator resolves a roster or spends anything.
		const draft = params.draft;
		if (draft === undefined || draft.trim().length === 0) {
			throw new Error(
				'`convene` with `action: "plan"` needs `draft`: your complete Markdown draft plan. Investigate and write it first, then convene the council to review it.',
			);
		}
		const coordinator = getCouncilCoordinator(host);
		// Native rows follow the coordinator's snapshots on the kickoff line already shown: a shape change
		// (state, round, a row's status) is sent at once, live stats at most once a second.
		let runId: string | undefined;
		let kickoffText = "";
		let lastShape = "";
		let lastEmitAt = 0;
		const unsubscribe = onUpdate
			? coordinator.subscribe(snapshot => {
					if (runId === undefined || snapshot.manifest.runId !== runId) return;
					const members = snapshotMembers(snapshot);
					const shape = snapshotShape(snapshot, members);
					const now = Date.now();
					if (shape === lastShape && now - lastEmitAt < PLAN_PROGRESS_INTERVAL_MS) return;
					lastShape = shape;
					lastEmitAt = now;
					onUpdate({
						content: [{ type: "text", text: kickoffText }],
						details: {
							action: "plan",
							runId,
							state: snapshot.manifest.state,
							round: conveneWatchedRound(snapshot.manifest)?.round,
							totalRounds: snapshot.manifest.config.rounds,
							launched: members.filter(member => member.kind === "reviewer").length,
							reviewers: snapshot.manifest.roster.filter(member => member.enabled).length,
							members,
						},
					});
				})
			: undefined;
		let manifest: CouncilManifest;
		try {
			manifest = await coordinator.start(params.task, {
				origin: "agent",
				draft,
				onKickoff: preview => {
					runId = preview.runId;
					kickoffText = formatCouncilKickoff(preview);
					onUpdate?.({
						content: [{ type: "text", text: kickoffText }],
						details: {
							action: "plan",
							runId: preview.runId,
							state: "dispatching",
							totalRounds: preview.rounds,
							members: kickoffMembers(preview),
							reviewers: preview.members.length,
						},
					});
				},
			});
			await coordinator.completion;
		} finally {
			unsubscribe?.();
		}
		const settled = coordinator.snapshot ?? manifest;
		const details: ConveneToolDetails = {
			action: "plan",
			runId: settled.runId,
			state: settled.state,
			answered: settled.rounds.at(-1)?.members.filter(member => member.status === "succeeded").length,
			launched: settled.rounds.at(-1)?.members.length,
			warnings: settled.warnings,
			cost: settled.usage.cost,
			totalRounds: settled.config.rounds,
			reviewers: settled.roster.filter(member => member.enabled).length,
			usage: settled.usage,
		};
		if (!isCouncilTerminalState(settled.state) || settled.state === "interrupted" || settled.state === "failed") {
			const reason = settled.failure?.reason ?? "the run did not complete";
			throw new Error(
				`Council ${settled.runId} ${settled.state}: ${sanitizeText(reason)}. Reviewer transcripts stay reachable through history://<agent-id>.`,
			);
		}
		const plan = await coordinator.finalPlan(settled);
		if (plan === undefined) {
			throw new Error(`Council ${settled.runId} completed without producing a final plan.`);
		}
		const planUrl = `local://${settled.outputPath}`;
		details.planUrl = planUrl;
		try {
			if (this.session.localProtocolOptions) {
				details.planFile = resolveLocalUrlToPath(planUrl, this.session.localProtocolOptions);
			}
		} catch {
			// No on-disk link; the card still shows the `local://` URL.
		}
		const truncated = plan.length > COUNCIL_TOOL_PLAN_CHAR_LIMIT;
		const body = truncated
			? `${plan.slice(0, COUNCIL_TOOL_PLAN_CHAR_LIMIT)}\n\n[truncated at ${COUNCIL_TOOL_PLAN_CHAR_LIMIT} of ${plan.length} characters — read ${planUrl} for the rest]`
			: plan;
		// Per-reviewer transcripts, not just the adjudicated result. The brief is one model's verdict on
		// the reviewers' findings, and a caller that wants to know what was dispositioned away has to
		// reach the reports themselves — most of all when the adjudicator runs on the caller's own
		// model, which is what an unassigned `adjudicator` role produces.
		const transcripts = settled.rounds
			.flatMap(round => round.members)
			.flatMap(member => member.agentIds ?? [])
			.map(agentId => `history://${agentId}`);
		const header = [
			`Council ${settled.runId} ${settled.state} over ${settled.config.rounds} round(s); ${details.answered ?? 0} of ${details.launched ?? 0} reviewers succeeded (${formatUsage(settled.usage)}).`,
			`This brief is yours to judge, not the user's plan: it is at ${planUrl} and was deliberately not submitted for plan review.`,
			...(transcripts.length > 0
				? [
						`Reviewer transcripts: ${transcripts.join(", ")}. Read them before trusting a disposition that rejected a finding you care about.`,
					]
				: []),
			...(settled.warnings.length > 0
				? ["", "Warnings:", ...settled.warnings.map(warning => `- ${sanitizeText(warning)}`)]
				: []),
		].join("\n");
		details.planStart = header.length + 2;
		return {
			content: [{ type: "text", text: `${header}\n\n${sanitizeText(body)}` }],
			details,
		};
	}
}
