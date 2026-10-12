/**
 * Mock council for `/council demo`: one typed, internally consistent run that exercises every council
 * surface (pane, lifecycle cards, stats, summary card, convene consult card, plan-review header)
 * without a model call.
 *
 * Pure on purpose — no I/O, no timers, no randomness. Every builder takes the wall-clock anchor it
 * should stamp, so the TUI driver (`modes/controllers/council-demo.ts`) owns playback and nothing
 * here can reach a session, a coordinator, or the disk.
 */
import { prompt } from "@oh-my-pi/pi-utils";
import { councilRoleLabel } from "../config/model-roles.fork";
import councilSummaryTemplate from "../prompts/council/summary.md" with { type: "text" };
import type { ConveneToolDetails, ConveneToolParams } from "../tools/convene";
import type { ConveneMemberDetails } from "../tools/convene-progress";
import type { CouncilCoordinatorSnapshot, CouncilMemberLiveProgress } from "./coordinator";
import {
	COUNCIL_ADJUDICATOR_PROGRESS_ORDER,
	COUNCIL_PLANNER_PROGRESS_ORDER,
	COUNCIL_PLANNER_PROGRESS_ROUND,
	type CouncilRunEventKind,
	type CouncilSummaryPayload,
} from "./events";
import {
	COUNCIL_PLAN_HEADINGS,
	type CouncilAdjudication,
	type CouncilDisposition,
	type CouncilGrade,
	councilSlotPrefix,
} from "./schema";
import {
	type CouncilManifest,
	type CouncilRoundMemberRecord,
	type CouncilUsage,
	councilStateLabel,
	isCouncilResumableManifest,
} from "./state";
import { addUsage, type CouncilRunStats, summarizeCouncilRun, zeroCouncilUsage } from "./stats";
import { councilArtifactUrl } from "./storage";

/** `/council demo` scenarios, in the order the usage line names them. `run` is the default. */
export const COUNCIL_DEMO_SCENARIOS = ["run", "still", "consult", "plan", "stop"] as const;
export type CouncilDemoScenario = (typeof COUNCIL_DEMO_SCENARIOS)[number];

export const COUNCIL_DEMO_RUN_ID = "demo-7f3a9c21";
export const COUNCIL_DEMO_TASK =
	"Add rate limiting to the public API: per-tenant token buckets on /v1/*, 429 responses with Retry-After, and an allowlist for internal callers.";
const OUTPUT_PATH = "council-add-rate-limiting-to-the-public-api-plan.md";
const REPO_ROOT = "/workspace/acme-api";
const FAKE_SHA256 = "4f9a1c0e7b2d8836a5e1f0c9d3b74e2a6c8f15d09e3b7a2c4d6e8f0a1b3c5d7e";
const LENS =
	"Review the draft as an independent senior engineer: verify every claim against the repository, and report only findings you can evidence.";
const CANCEL_REASON = "Council run cancelled";
/** Lifecycle-card content cap, mirroring the coordinator's `COUNCIL_RUN_EVENT_CHAR_LIMIT`. */
const RUN_EVENT_CHAR_LIMIT = 300;
/** Summary warning bounds, mirroring the coordinator's `#deliverSummary`. */
const SUMMARY_WARNING_COUNT_LIMIT = 8;
const SUMMARY_WARNING_CHAR_LIMIT = 500;

const PLANNER = { model: "anthropic/claude-opus-5-5", effort: "xhigh" } as const;
const ADJUDICATOR = { model: "openai-codex/gpt-6-sol", effort: "high" } as const;
const MAIN_AGENT_ID = "demo-main";

interface DemoReviewer {
	role: string;
	model: string;
	effort: string | null;
	advisor: boolean;
	rounds: number[];
}

/** Reviewer 1 & 2 serve both rounds, Reviewer 3 is pinned to round 1, Reviewer 4 to round 2. */
const REVIEWERS: readonly DemoReviewer[] = [
	{ role: "council1", model: "openai-codex/gpt-6", effort: "xhigh", advisor: false, rounds: [1, 2] },
	{ role: "council2", model: "google/gemini-3-pro", effort: "high", advisor: true, rounds: [1, 2] },
	{ role: "council3", model: "xai/grok-4.7", effort: "medium", advisor: false, rounds: [1] },
	{ role: "council4", model: "moonshotai/kimi-k3", effort: null, advisor: false, rounds: [2] },
];

function usage(requests: number, tokens: number, cost: number): CouncilUsage {
	return { requests, tokens, cost };
}

const PLANNER_USAGE = usage(9, 148_200, 1.842);
/** Final charge per `<role>:<round>` slot; a failed slot keeps what it spent before failing. */
const MEMBER_USAGE: Readonly<Record<string, CouncilUsage>> = {
	"council1:1": usage(14, 212_400, 1.238),
	"council2:1": usage(11, 176_900, 0.612),
	"council3:1": usage(4, 41_300, 0.196),
	"council1:2": usage(9, 158_000, 0.941),
	"council2:2": usage(8, 131_700, 0.438),
	"council4:2": usage(10, 167_300, 0.214),
};
const ADJUDICATOR_USAGE: Readonly<Record<number, CouncilUsage>> = {
	1: usage(3, 96_400, 0.721),
	2: usage(3, 104_800, 0.783),
};

function memberAgentId(role: string, round: number): string {
	return `demo-${role}-r${round}`;
}

function adjudicatorAgentId(round: number): string {
	return `demo-adjudicator-r${round}`;
}

function consultAgentId(role: string): string {
	return `demo-consult-${role}`;
}

/** Every child id the demo mints, with the label a transcript click names. */
const AGENT_LABELS: Readonly<Record<string, string>> = Object.fromEntries([
	...REVIEWERS.flatMap(reviewer =>
		reviewer.rounds.map(
			round => [memberAgentId(reviewer.role, round), `${councilRoleLabel(reviewer.role)} r${round}`] as const,
		),
	),
	...[1, 2].map(round => [adjudicatorAgentId(round), `Adjudicator r${round}`] as const),
	...REVIEWERS.slice(0, 3).map(reviewer => [consultAgentId(reviewer.role), councilRoleLabel(reviewer.role)] as const),
]);

/** Every demo child id, for the summary card's resolvable-transcript set. */
export const COUNCIL_DEMO_AGENT_IDS: ReadonlySet<string> = new Set(Object.keys(AGENT_LABELS));

/** The label of a demo child id, or undefined for a real agent. */
export function councilDemoAgentLabel(agentId: string): string | undefined {
	return Object.hasOwn(AGENT_LABELS, agentId) ? AGENT_LABELS[agentId] : undefined;
}

// ─── Plan ─────────────────────────────────────────────────────────────────────

const PLAN_SECTIONS: Record<(typeof COUNCIL_PLAN_HEADINGS)[number], string> = {
	Context: [
		"The public API (`/v1/*`) has no request limits. One tenant's batch job saturated the database pool twice last month, and support has no lever short of revoking the key.",
		"",
		"Goal: per-tenant token buckets with honest `429` responses, without slowing the hot path or locking out internal services.",
	].join("\n"),
	Approach: [
		"1. **Coarse IP pre-check** ahead of body parsing: a fixed 600 req/min window per client IP sheds floods before the JSON parser runs.",
		"2. **Keyed limiter** after authentication: a Redis token bucket per **tenant id** (not per API key, so key rotation cannot reset a quota), refilled by `token-bucket.lua` in one round trip.",
		"3. **Responses**: `429` with `Retry-After` rounded *up* to the next whole second, plus `RateLimit-Limit` / `RateLimit-Remaining` headers on every response.",
		"4. **Internal callers** authenticate with a service key and get their own tier instead of a bypass; the allowlist matches on the authenticated principal, never `X-Forwarded-For`.",
		"5. **Fail open**: on a Redis error, fall back to an in-process bucket and log once per minute.",
	].join("\n"),
	"Critical files & anchors": [
		"- `src/http/middleware/index.ts` — mount order: `ipPrecheck` before `bodyParser`, `tenantLimiter` after `authenticate`.",
		"- `src/limits/token-bucket.lua` — atomic refill + take; returns remaining tokens and the refill delay in ms.",
		"- `src/limits/tenant-limiter.ts` (new) — loads the bucket, sets headers, raises `RateLimitedError`.",
		"- `src/http/errors.ts` — map `RateLimitedError` to `429` with `Retry-After`.",
		"- `src/config/server.ts` — pin `trustProxy` to the load balancer CIDR.",
	].join("\n"),
	Verification: [
		"- Unit: bucket refill math at the boundary (`Retry-After` never early), rotation keeps the tenant's bucket.",
		"- Integration: two keys of one tenant share a quota; a service key gets the internal tier.",
		"- Load: `test/load/limits.k6.js` with **three tenants** to check cross-tenant fairness.",
		'- Rollout: watch `http_responses_total{status="429",source="limiter"}` against upstream 429s.',
	].join("\n"),
	"Assumptions & contingencies": [
		"- Tenant ids are stable across key rotation (confirmed in `resolveApiKey`).",
		"- If Redis latency exceeds 5 ms p99 under load, move the bucket script to the regional replica.",
		"- Per-plan tiers are out of scope until a tier model exists.",
	].join("\n"),
};

/** A published-plan body under the five council plan headings, for the plan-review overlay. */
export const COUNCIL_DEMO_PLAN = [
	"# Rate limiting for the public API",
	...COUNCIL_PLAN_HEADINGS.flatMap(heading => ["", `## ${heading}`, "", PLAN_SECTIONS[heading]]),
	"",
].join("\n");

// ─── Findings and adjudication ────────────────────────────────────────────────

interface DemoFinding {
	impact: string;
	disposition: CouncilDisposition;
	reason: string;
	step: string;
	/** Finding id of the canonical finding a duplicate repeats. */
	duplicateOf?: string;
}

/** Findings per `<role>:<round>` slot, in report order; ids are derived from the slot prefix. */
const FINDINGS: Readonly<Record<string, readonly DemoFinding[]>> = {
	"council1:1": [
		{
			impact: "Buckets keyed on the raw API key let a tenant rotate keys to reset its quota.",
			disposition: "accepted",
			reason: "Confirmed: rotation mints a fresh bucket. The plan now keys buckets on the tenant id.",
			step: "Approach",
		},
		{
			impact: "The limiter runs after body parsing, so a flood of large POSTs is parsed before it is rejected.",
			disposition: "accepted with modification",
			reason:
				"Valid, but moving the keyed limiter ahead of auth loses the tenant. Split into a cheap IP pre-check plus the keyed limiter.",
			step: "Approach",
		},
		{
			impact: "Redis INCR without EXPIRE leaks one key per API key ever seen.",
			disposition: "rejected",
			reason: "The cited path is the legacy counter the plan deletes; the bucket script sets a TTL.",
			step: "Critical files & anchors",
		},
	],
	"council2:1": [
		{
			impact: "Rotating API keys resets the limiter, so a tenant can bypass its quota.",
			disposition: "duplicate",
			reason: "Same root cause as the key-rotation finding.",
			step: "Approach",
			duplicateOf: "A1",
		},
		{
			impact: "Limits should eventually vary by customer plan.",
			disposition: "unactionable",
			reason: "No tier model exists yet; recorded as out of scope.",
			step: "Assumptions & contingencies",
		},
	],
	"council1:2": [
		{
			impact:
				"Retry-After truncates a millisecond refill to whole seconds, so clients retry early and are rejected again.",
			disposition: "accepted",
			reason: "Reproduced from the bucket math. Retry-After now rounds up.",
			step: "Approach",
		},
	],
	"council2:2": [
		{
			impact:
				"The internal allowlist matches X-Forwarded-For, which any client can spoof unless trustProxy is pinned.",
			disposition: "accepted",
			reason:
				"Confirmed in server config. The allowlist now matches the authenticated principal and trustProxy is pinned.",
			step: "Critical files & anchors",
		},
		{
			impact: "The keyed limiter still runs after JSON body parsing.",
			disposition: "duplicate",
			reason: "Already covered by the IP pre-check accepted in round 1.",
			step: "Approach",
			duplicateOf: "A2",
		},
	],
	"council4:2": [
		{
			impact: "No metric separates limiter rejections from upstream 429s, so the rollout cannot be watched.",
			disposition: "accepted with modification",
			reason: "Add a `source` label to the existing http_responses_total instead of a new metric family.",
			step: "Verification",
		},
		{
			impact: "A Redis outage fails every request closed.",
			disposition: "rejected",
			reason: "The plan already fails open with an in-process bucket; the finding missed that section.",
			step: "Assumptions & contingencies",
		},
		{
			impact: "The load test covers a single tenant, so cross-tenant fairness is untested.",
			disposition: "accepted",
			reason: "Load test now drives three tenants.",
			step: "Verification",
		},
	],
};

/** Grades per round, by 1-based roster slot. Reviewer 3 never reports, so the harness derives its `F`. */
const GRADES: Readonly<Record<number, readonly { slot: number; grade: CouncilGrade; reason: string }[]>> = {
	1: [
		{ slot: 1, grade: "A", reason: "Found the key-rotation bypass and the parse-before-reject ordering." },
		{ slot: 2, grade: "C", reason: "One duplicate and one unactionable suggestion." },
	],
	2: [
		{ slot: 1, grade: "S", reason: "Caught the early-retry bug with a reproduction." },
		{ slot: 2, grade: "B", reason: "Spoofable allowlist is real; the other finding repeated round 1." },
		{ slot: 4, grade: "A", reason: "Metrics and fairness gaps were both actionable." },
	],
};

function findingIds(role: string, round: number): string[] {
	const order = REVIEWERS.findIndex(reviewer => reviewer.role === role);
	const prefix = councilSlotPrefix((round - 1) * REVIEWERS.length + order);
	return (FINDINGS[`${role}:${round}`] ?? []).map((_finding, index) => `${prefix}${index + 1}`);
}

function buildAdjudications(): Map<number, CouncilAdjudication> {
	const adjudications = new Map<number, CouncilAdjudication>();
	for (const round of [1, 2]) {
		const dispositions = REVIEWERS.filter(reviewer => reviewer.rounds.includes(round)).flatMap(reviewer => {
			const ids = findingIds(reviewer.role, round);
			return (FINDINGS[`${reviewer.role}:${round}`] ?? []).map((finding, index) => ({
				id: ids[index]!,
				disposition: finding.disposition,
				reason: finding.reason,
				step: finding.step,
				...(finding.duplicateOf ? { duplicateOf: finding.duplicateOf } : {}),
			}));
		});
		adjudications.set(round, { plan: COUNCIL_DEMO_PLAN, dispositions, grades: [...(GRADES[round] ?? [])] });
	}
	return adjudications;
}

const ADJUDICATIONS: ReadonlyMap<number, CouncilAdjudication> = buildAdjudications();

/** Finding id → its one-line impact, as the summary card reads from reviewer reports. */
export const COUNCIL_DEMO_FINDING_SUMMARIES: ReadonlyMap<string, string> = new Map(
	REVIEWERS.flatMap(reviewer =>
		reviewer.rounds.flatMap(round => {
			const ids = findingIds(reviewer.role, round);
			return (FINDINGS[`${reviewer.role}:${round}`] ?? []).map(
				(finding, index) => [ids[index]!, finding.impact] as const,
			);
		}),
	),
);

/**
 * The adjudications a manifest has actually reached: only rounds with a persisted round/final plan
 * version, so an interrupted demo run never reports a disposition for a round it did not judge.
 */
export function councilDemoAdjudications(manifest: CouncilManifest): Map<number, CouncilAdjudication> {
	const judged = new Set(
		manifest.planVersions.filter(version => version.kind !== "draft").map(version => version.round),
	);
	return new Map([...ADJUDICATIONS].filter(([round]) => judged.has(round)));
}

// ─── Lifecycle cards ──────────────────────────────────────────────────────────

/** A `council-run` lifecycle card, presented live-only by the driver. */
export interface CouncilDemoCard {
	kind: CouncilRunEventKind;
	content: string;
	round?: number;
	/** Terminal card only: the persisted stats projection. */
	stats?: CouncilRunStats;
}

function card(kind: CouncilRunEventKind, content: string, options: { round?: number; stats?: CouncilRunStats } = {}) {
	const line = content.replace(/\s+/g, " ").trim().slice(0, RUN_EVENT_CHAR_LIMIT);
	return { kind, content: line, ...options } satisfies CouncilDemoCard;
}

function kickoffCard(manifest: CouncilManifest): CouncilDemoCard {
	const roster = manifest.roster.filter(member => member.enabled);
	const models = roster
		.map(
			member =>
				`${councilRoleLabel(member.role)}=${member.resolvedModel}${manifest.rounds.length > 1 ? ` r${member.rounds.join(",")}` : ""}`,
		)
		.join(", ");
	return card(
		"kickoff",
		`Council ${manifest.runId} started: planner Main (${manifest.planner.resolvedModel}), adjudicator ${manifest.adjudicator.resolvedModel} (${manifest.adjudicator.mode}), ${roster.length} member(s) [${models}], ${manifest.rounds.length} round(s).`,
	);
}

/** The card `cancel()` emits before draining. */
export function councilDemoCancelCard(runId: string): CouncilDemoCard {
	return card("cancel", `Council ${runId} cancellation requested.`);
}

/** The terminal card, worded as the coordinator's `#emitTerminalEvent`, with the persisted stats. */
export function councilDemoTerminalCard(manifest: CouncilManifest): CouncilDemoCard {
	const stats = summarizeCouncilRun(manifest, councilDemoAdjudications(manifest));
	const recovery = isCouncilResumableManifest(manifest)
		? `resumable: /council resume ${manifest.runId}`
		: "terminal, start a new run";
	const final = manifest.published ? `local://${manifest.outputPath}` : "not published";
	return card(
		"terminal",
		`Council ${manifest.runId} ${councilStateLabel(manifest.state)}: ${stats.reviewersSucceeded}/${stats.reviewersTotal} reviewers succeeded. Final: ${final}; ${recovery}.`,
		{ stats },
	);
}

/** The summary card's immediate content and details, rendered exactly as `#deliverSummary` does. */
export function councilDemoSummary(manifest: CouncilManifest): { content: string; details: CouncilSummaryPayload } {
	const members = manifest.rounds.flatMap(round => round.members);
	const rawWarnings = [
		...manifest.warnings,
		...(manifest.degraded ? ["Council completed with degradation."] : []),
		...(manifest.failure ? [manifest.failure.reason] : []),
	];
	const warningLimit =
		rawWarnings.length > SUMMARY_WARNING_COUNT_LIMIT ? SUMMARY_WARNING_COUNT_LIMIT - 1 : SUMMARY_WARNING_COUNT_LIMIT;
	const boundedWarnings = rawWarnings.slice(0, warningLimit).map(warning =>
		warning
			.replace(/[\u0000-\u001f\u007f]+/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, SUMMARY_WARNING_CHAR_LIMIT),
	);
	if (rawWarnings.length > warningLimit)
		boundedWarnings.push(`${rawWarnings.length - warningLimit} additional warnings omitted.`);
	const finalUrl = manifest.published ? `local://${manifest.outputPath}` : "not published";
	const manifestUrl = councilArtifactUrl(manifest.runId, "manifest.json");
	const content = prompt.render(councilSummaryTemplate, {
		outcome: manifest.state,
		taskPreview: manifest.task.replace(/\s+/g, " ").trim().slice(0, 160),
		succeeded: members.filter(member => member.status === "succeeded").length,
		failed: members.filter(member => member.status === "failed").length,
		finalUrl,
		manifestUrl,
		warnings: boundedWarnings.filter(Boolean).join(" "),
		resumeHint: isCouncilResumableManifest(manifest) ? `Resume: /council resume ${manifest.runId}` : "",
	});
	return { content, details: { runId: manifest.runId, manifestUrl, finalUrl } };
}

// ─── Run timeline ─────────────────────────────────────────────────────────────

/** One step of a scripted child: what the pane's live row says it is doing. */
interface LiveBeat {
	intent: string;
	tool?: string;
	args?: string;
	output?: string;
}

/** A reviewer's per-frame script entry. A script ends at its `done` / `fail` entry. */
type ReviewerBeat =
	| ({ kind: "work" } & LiveBeat)
	| ({ kind: "retry"; error: string } & LiveBeat)
	| { kind: "fail"; reason: string }
	| { kind: "done" };

function work(intent: string, tool?: string, args?: string, output?: string): ReviewerBeat {
	return { kind: "work", intent, tool, args, output };
}

const R3_FAILURE =
	'xai 503 Service Unavailable: {"error":{"type":"overloaded_error","message":"grok-4.7 is temporarily overloaded; please retry shortly."}}';
const R3_WARNING = `Reviewer 3 round 1 failed after 1 attempt; the round continued with 2 of 3 reviewers. Provider response: {"error":{"code":"service_unavailable","type":"overloaded_error","message":"grok-4.7 is temporarily overloaded; please retry shortly.","param":null,"request_id":"req_01JB7Q2W9X4ZC8M5T3N6R1V0KD","upstream":{"region":"us-east-2","shard":"inference-b7","queue_depth":4182,"retry_after_ms":30000,"trace":"7f3a9c21e04b44d2a1c9b6f08e2d7c55"}}}`;
const R2_RETRY =
	"429 RESOURCE_EXHAUSTED: Quota exceeded for generate_content requests per minute. Retrying in 4s (attempt 2 of 5).";

const ROUND1_SCRIPTS: Readonly<Record<string, readonly ReviewerBeat[]>> = {
	council1: [
		work("Reading the middleware chain the draft modifies", "read", "src/http/middleware/index.ts"),
		work("Looking for existing throttling code", "grep", "rateLimit|throttle  src/"),
		work("Checking how API keys resolve to tenants", "lsp", "references resolveApiKey  src/auth/keys.ts:41"),
		work("Scouting every Redis client call site", "task", "council-scout: map every Redis client call site"),
		work("Verifying the 429 error path", "read", "src/http/errors.ts:40-96"),
		work("Finding every TokenBucket construction", "ast_grep", "new TokenBucket($$$)"),
		work("Checking the bucket refill script", "read", "src/limits/token-bucket.lua"),
		work(
			"Writing up findings",
			undefined,
			undefined,
			"Bucket keys come from the raw Authorization header, so rotating a key resets the quota.",
		),
		{ kind: "done" },
	],
	council2: [
		work("Reading the documented limits", "read", "docs/api/limits.md"),
		work("Mapping the HTTP layer", "glob", "src/http/**/*.ts"),
		{ kind: "retry", error: R2_RETRY, intent: "Mapping the HTTP layer" },
		{ kind: "retry", error: R2_RETRY, intent: "Mapping the HTTP layer" },
		work("Checking proxy trust for the allowlist", "grep", "X-Forwarded-For|trustProxy  src/"),
		work("Reading the proxy configuration", "read", "src/config/server.ts"),
		work("Confirming the trust proxy setting", "lsp", "hover app.set  src/config/server.ts:27"),
		work("Writing up findings", undefined, undefined, "Two keys of one tenant get two buckets today."),
		work("Writing up findings", undefined, undefined, "Tiered limits would need a plan model first."),
		{ kind: "done" },
	],
	council3: [
		work("Reading the middleware chain the draft modifies", "read", "src/http/middleware/index.ts"),
		work("Finding Redis usage", "grep", "redis\\.  src/"),
		work("Reading the Redis client wrapper", "read", "src/limits/redis.ts"),
		{ kind: "fail", reason: R3_FAILURE },
	],
};

const ROUND2_SCRIPTS: Readonly<Record<string, readonly ReviewerBeat[]>> = {
	council1: [
		work("Reading the revised plan", "read", `local://council-${COUNCIL_DEMO_RUN_ID}-round1.md`),
		work("Tracing the Retry-After computation", "grep", "Retry-After  src/"),
		work("Checking the refill rounding", "read", "src/limits/token-bucket.lua:18-44"),
		work("Confirming the header writer", "lsp", "definition setRetryAfter  src/http/errors.ts:71"),
		work(
			"Writing up findings",
			undefined,
			undefined,
			"Retry-After floors a 1400 ms refill to 1 s; clients retry early.",
		),
		{ kind: "done" },
	],
	council2: [
		work("Reading the revised plan", "read", `local://council-${COUNCIL_DEMO_RUN_ID}-round1.md`),
		work("Checking the allowlist match", "grep", "allowlist|X-Forwarded-For  src/"),
		work("Reading the trust proxy setting", "read", "src/config/server.ts:20-40"),
		work(
			"Writing up findings",
			undefined,
			undefined,
			"trustProxy is `true`, so any client can claim an internal IP.",
		),
		{ kind: "done" },
	],
	council4: [
		work("Reading the revised plan", "read", `local://council-${COUNCIL_DEMO_RUN_ID}-round1.md`),
		work("Finding the load tests", "glob", "test/load/**"),
		work("Reading the limits load test", "read", "test/load/limits.k6.js"),
		work("Looking for response metrics", "grep", "http_responses_total  src/"),
		work("Scouting the metrics pipeline", "task", "council-scout: map every metric the HTTP layer emits"),
		work(
			"Writing up findings",
			undefined,
			undefined,
			"The k6 script drives one API key; fairness across tenants is untested.",
		),
		{ kind: "done" },
	],
};

const ADJUDICATOR_BEATS: Readonly<Record<number, readonly LiveBeat[]>> = {
	1: [
		{
			intent: "Reading Reviewer 1's report",
			tool: "read",
			args: `local://council-${COUNCIL_DEMO_RUN_ID}-council1-r1.json`,
		},
		{ intent: "Verifying the key-rotation finding", tool: "grep", args: "tenantId|Authorization  src/http/" },
		{ intent: "Writing dispositions and the revised plan", output: "A1 accepted; B1 duplicates A1." },
	],
	2: [
		{
			intent: "Reading Reviewer 4's report",
			tool: "read",
			args: `local://council-${COUNCIL_DEMO_RUN_ID}-council4-r2.json`,
		},
		{ intent: "Checking the Redis fallback claim", tool: "read", args: "src/limits/tenant-limiter.ts" },
		{ intent: "Grading reviewers and writing the final plan", output: "H2 rejected: the plan already fails open." },
	],
};

const PLANNER_BEATS: readonly LiveBeat[] = [
	{ intent: "Reading how routes are mounted", tool: "read", args: "src/http/server.ts" },
	{ intent: "Finding the middleware order", tool: "grep", args: "app\\.use\\(  src/http/" },
	{ intent: "Checking the Redis client's API", tool: "lsp", args: "hover RedisClient.eval  src/limits/redis.ts:12" },
];

/** One step of a `run` playback: wait `delayMs`, show `snapshot`, then present `card` if any. */
export interface CouncilDemoFrame {
	/** Short phase name, for logs and the report. */
	phase: string;
	delayMs: number;
	/** Offset from the run's start. */
	atMs: number;
	snapshot: CouncilCoordinatorSnapshot;
	card?: CouncilDemoCard;
}

export interface CouncilDemoRun {
	frames: CouncilDemoFrame[];
	/** Index of the busiest mid-round-1 frame (`still`). */
	stillIndex: number;
}

function scaled(total: CouncilUsage, fraction: number): CouncilUsage {
	const clamped = Math.max(0, Math.min(1, fraction));
	return {
		requests: Math.max(1, Math.round(total.requests * clamped)),
		tokens: Math.round(total.tokens * clamped),
		cost: Math.round(total.cost * clamped * 10_000) / 10_000,
	};
}

function sum(...parts: (CouncilUsage | undefined)[]): CouncilUsage {
	const total = zeroCouncilUsage();
	for (const part of parts) addUsage(total, part);
	return total;
}

function usageOf(progress: CouncilMemberLiveProgress): CouncilUsage {
	return { requests: progress.requests, tokens: progress.tokens, cost: progress.cost };
}

/** Whole-run total, re-derived from the per-role buckets exactly as the coordinator keeps it. */
function recomputeUsage(manifest: CouncilManifest): void {
	manifest.usage = sum(
		manifest.plannerUsage,
		...manifest.rounds.flatMap(round => round.members.map(member => member.usage)),
		manifest.adjudicatorUsage,
	);
}

function pendingMember(reviewer: DemoReviewer): CouncilRoundMemberRecord {
	return {
		role: reviewer.role,
		order: REVIEWERS.indexOf(reviewer),
		status: "pending",
		attempts: 0,
		startedAt: null,
		finishedAt: null,
		artifact: null,
		resolvedModel: null,
		authFallbackUsed: false,
		failureReason: null,
		findingIds: [],
	};
}

function initialManifest(iso: string): CouncilManifest {
	return {
		version: 2,
		runId: COUNCIL_DEMO_RUN_ID,
		sessionId: "demo-session",
		mainAgentId: MAIN_AGENT_ID,
		state: "dispatching",
		task: COUNCIL_DEMO_TASK,
		repoRoot: REPO_ROOT,
		origin: "command",
		outputPath: OUTPUT_PATH,
		timestamps: { createdAt: iso, updatedAt: iso, startedAt: iso },
		config: {
			members: REVIEWERS.map((reviewer, order) => ({
				role: reviewer.role,
				enabled: true,
				order,
				...(reviewer.rounds.length === 1 ? { round: reviewer.rounds[0] === 1 ? (1 as const) : (2 as const) } : {}),
			})),
			rounds: 2,
			advisor: { reviewers: false, adjudicator: false },
		},
		roster: REVIEWERS.map((reviewer, order) => ({
			role: reviewer.role,
			enabled: true,
			order,
			rounds: [...reviewer.rounds],
			advisor: reviewer.advisor,
			requestedSelector: reviewer.effort ? `${reviewer.model}:${reviewer.effort}` : reviewer.model,
			resolvedModel: reviewer.model,
			effort: reviewer.effort,
			lens: LENS,
		})),
		planner: {
			mode: "main",
			role: "main",
			requestedSelector: "@main",
			resolvedModel: PLANNER.model,
			effort: PLANNER.effort,
			advisor: false,
		},
		adjudicator: {
			mode: "delegated",
			requestedSelector: `${ADJUDICATOR.model}:${ADJUDICATOR.effort}`,
			resolvedModel: ADJUDICATOR.model,
			effort: ADJUDICATOR.effort,
			advisor: false,
			capturedAt: iso,
			agentIds: [],
		},
		instructionSnapshot: {
			artifact: {
				url: councilArtifactUrl(COUNCIL_DEMO_RUN_ID, "instructions.json"),
				sha256: FAKE_SHA256,
				bytes: 18_432,
			},
			sha256: FAKE_SHA256,
		},
		rounds: [1, 2].map(round => ({
			round,
			status: "pending" as const,
			startedAt: null,
			finishedAt: null,
			members: REVIEWERS.filter(reviewer => reviewer.rounds.includes(round)).map(pendingMember),
		})),
		planVersions: [],
		usage: zeroCouncilUsage(),
		adjudicationBudget: { injectedChars: 0, cap: 500_000 },
		warnings: ["Reviewer 4 has no thinking effort configured; it runs at the provider default."],
		degraded: false,
	};
}

/** Mutable working state that captures an immutable snapshot per frame. */
class DemoTimeline {
	readonly frames: CouncilDemoFrame[] = [];
	readonly manifest: CouncilManifest;
	members: CouncilMemberLiveProgress[] = [];
	mainPlanning: { streaming: boolean } | undefined;
	#atMs = 0;
	#pendingDelayMs = 0;

	constructor(readonly startedAtMs: number) {
		this.manifest = initialManifest(this.iso());
	}

	get nowMs(): number {
		return this.startedAtMs + this.#atMs;
	}

	iso(): string {
		return new Date(this.nowMs).toISOString();
	}

	wait(delayMs: number): void {
		this.#atMs += delayMs;
		this.#pendingDelayMs += delayMs;
		this.manifest.timestamps.updatedAt = this.iso();
	}

	capture(phase: string, card?: CouncilDemoCard): number {
		this.frames.push({
			phase,
			delayMs: this.#pendingDelayMs,
			atMs: this.#atMs,
			snapshot: structuredClone({
				manifest: this.manifest,
				members: this.members,
				mainTurnOwned: false,
				...(this.mainPlanning ? { mainPlanning: this.mainPlanning } : {}),
			}),
			...(card ? { card } : {}),
		});
		this.#pendingDelayMs = 0;
		return this.frames.length - 1;
	}

	setLive(progress: CouncilMemberLiveProgress): void {
		const index = this.members.findIndex(
			member => member.round === progress.round && member.order === progress.order,
		);
		if (index >= 0) this.members[index] = progress;
		else this.members.push(progress);
	}

	dropLive(round: number, order: number): void {
		this.members = this.members.filter(member => member.round !== round || member.order !== order);
	}

	live(round: number, order: number): CouncilMemberLiveProgress | undefined {
		return this.members.find(member => member.round === round && member.order === order);
	}
}

function liveBeat(
	base: Pick<CouncilMemberLiveProgress, "agentId" | "round" | "role" | "order">,
	beat: LiveBeat,
	spent: CouncilUsage,
	previous: CouncilMemberLiveProgress | undefined,
): CouncilMemberLiveProgress {
	const recentOutput = beat.output
		? [...(previous?.recentOutput ?? []), beat.output].slice(-3)
		: (previous?.recentOutput ?? []);
	return {
		...base,
		attempt: 1,
		status: "running",
		lastIntent: beat.intent,
		currentTool: beat.tool,
		currentToolArgs: beat.args,
		recentOutput,
		...spent,
	};
}

/** Start every reviewer of `round`: the round runs, each slot gets its first attempt and child id. */
function startRound(timeline: DemoTimeline, round: number): void {
	const record = timeline.manifest.rounds[round - 1]!;
	const now = timeline.iso();
	record.status = "running";
	record.startedAt = now;
	for (const member of record.members) {
		const reviewer = REVIEWERS[member.order]!;
		member.status = "running";
		member.attempts = 1;
		member.startedAt = now;
		member.resolvedModel = reviewer.effort ? `${reviewer.model}:${reviewer.effort}` : reviewer.model;
		member.agentIds = [memberAgentId(reviewer.role, round)];
	}
	timeline.manifest.state = "reviewing";
}

/** Advance every still-running reviewer of `round` by its `beat`-th script entry. */
function reviewBeat(
	timeline: DemoTimeline,
	round: number,
	scripts: Readonly<Record<string, readonly ReviewerBeat[]>>,
	beat: number,
): void {
	const record = timeline.manifest.rounds[round - 1]!;
	for (const member of record.members) {
		if (member.status !== "running") continue;
		const script = scripts[member.role] ?? [];
		const entry = script[beat];
		if (!entry) continue;
		const slotKey = `${member.role}:${round}`;
		const final = MEMBER_USAGE[slotKey] ?? zeroCouncilUsage();
		const now = timeline.iso();
		if (entry.kind === "done" || entry.kind === "fail") {
			timeline.dropLive(round, member.order);
			member.finishedAt = now;
			member.usage = { ...final };
			if (entry.kind === "done") {
				member.status = "succeeded";
				member.findingIds = findingIds(member.role, round);
				member.artifact = {
					url: councilArtifactUrl(COUNCIL_DEMO_RUN_ID, `${member.role}-r${round}.json`),
					sha256: FAKE_SHA256,
					bytes: 2_400 + member.findingIds.length * 1_350,
				};
			} else {
				member.status = "failed";
				member.failureReason = entry.reason;
				timeline.manifest.degraded = true;
				timeline.manifest.warnings.push(R3_WARNING);
			}
			recomputeUsage(timeline.manifest);
			continue;
		}
		const doneAt = script.findIndex(candidate => candidate.kind === "done" || candidate.kind === "fail");
		const spent = scaled(final, (beat + 1) / Math.max(1, doneAt + 1));
		const previous = timeline.live(round, member.order);
		const base = { agentId: memberAgentId(member.role, round), round, role: member.role, order: member.order };
		if (entry.kind === "retry") {
			timeline.setLive({
				...liveBeat(base, { intent: entry.intent }, previous ? usageOf(previous) : spent, previous),
				retryState: {
					attempt: 2,
					maxAttempts: 5,
					delayMs: 4_000,
					errorMessage: entry.error,
					startedAtMs: previous?.retryState?.startedAtMs ?? timeline.nowMs,
				},
			});
		} else {
			timeline.setLive(liveBeat(base, entry, spent, previous));
		}
	}
}

/** Settle `round` once its last reviewer reports; returns the round-settle card. */
function settleRound(timeline: DemoTimeline, round: number): CouncilDemoCard {
	const record = timeline.manifest.rounds[round - 1]!;
	record.status = "settled";
	record.finishedAt = timeline.iso();
	const succeeded = record.members.filter(member => member.status === "succeeded").length;
	const findings = record.members.reduce((total, member) => total + member.findingIds.length, 0);
	return card(
		"round-settle",
		`Council round ${round} settled: ${succeeded}/${record.members.length} reviewers succeeded, ${findings} findings.`,
		{ round },
	);
}

function roundStartCard(timeline: DemoTimeline, round: number): CouncilDemoCard {
	const record = timeline.manifest.rounds[round - 1]!;
	return card(
		"round-start",
		`Council round ${round}/${timeline.manifest.rounds.length} started: ${record.members.length} reviewer(s) running.`,
		{ round },
	);
}

/** Run one delegated adjudication: a fresh child id, scripted live beats, then its charge lands. */
function adjudicate(timeline: DemoTimeline, round: number, beatDelayMs: number): void {
	const agentId = adjudicatorAgentId(round);
	timeline.manifest.state = "adjudicating";
	timeline.manifest.adjudicator.agentIds = [...(timeline.manifest.adjudicator.agentIds ?? []), agentId];
	const beats = ADJUDICATOR_BEATS[round] ?? [];
	const final = ADJUDICATOR_USAGE[round] ?? zeroCouncilUsage();
	beats.forEach((beat, index) => {
		if (index > 0) timeline.wait(beatDelayMs);
		timeline.setLive(
			liveBeat(
				{
					agentId,
					round: COUNCIL_PLANNER_PROGRESS_ROUND,
					role: "adjudicator",
					order: COUNCIL_ADJUDICATOR_PROGRESS_ORDER,
				},
				beat,
				scaled(final, (index + 1) / (beats.length + 1)),
				timeline.live(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_ADJUDICATOR_PROGRESS_ORDER),
			),
		);
		timeline.capture(`adjudicating round ${round}`);
	});
}

/** The adjudication's plan version lands and its charge settles into the adjudicator bucket. */
function settleAdjudication(timeline: DemoTimeline, round: number, kind: "round" | "final"): void {
	timeline.dropLive(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_ADJUDICATOR_PROGRESS_ORDER);
	timeline.manifest.adjudicatorUsage = sum(timeline.manifest.adjudicatorUsage, ADJUDICATOR_USAGE[round]);
	timeline.manifest.planVersions.push({
		version: timeline.manifest.planVersions.length + 1,
		round,
		kind,
		artifact: {
			url: councilArtifactUrl(COUNCIL_DEMO_RUN_ID, `round${round}.md`),
			sha256: FAKE_SHA256,
			bytes: COUNCIL_DEMO_PLAN.length,
		},
		createdAt: timeline.iso(),
	});
	recomputeUsage(timeline.manifest);
}

function plannerLive(beat: LiveBeat, spent: CouncilUsage, previous: CouncilMemberLiveProgress | undefined) {
	return liveBeat(
		{
			agentId: MAIN_AGENT_ID,
			round: COUNCIL_PLANNER_PROGRESS_ROUND,
			role: "planner",
			order: COUNCIL_PLANNER_PROGRESS_ORDER,
		},
		beat,
		spent,
		previous,
	);
}

/**
 * The `run` scenario: dispatch, Main planning (streaming, then waiting on the user), round 1 with a
 * provider retry and a failed reviewer, round-1 adjudication, the round transition, round 2,
 * the final adjudication, publication, and a `completed-degraded` terminal frame. ≈34 s end to end.
 */
export function buildCouncilDemoRun(startedAtMs: number): CouncilDemoRun {
	const timeline = new DemoTimeline(startedAtMs);
	const { manifest } = timeline;
	const BEAT_MS = 1_000;

	timeline.capture("dispatching", kickoffCard(manifest));

	// Planning: Main streams three tool turns, hands the conversation back, then submits.
	manifest.state = "planning";
	timeline.mainPlanning = { streaming: true };
	PLANNER_BEATS.forEach((beat, index) => {
		timeline.wait(index === 0 ? 1_200 : BEAT_MS);
		const previous = timeline.live(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_PLANNER_PROGRESS_ORDER);
		timeline.setLive(plannerLive(beat, scaled(PLANNER_USAGE, (index + 1) / 6), previous));
		timeline.capture("planning (streaming)");
	});
	timeline.wait(BEAT_MS);
	timeline.mainPlanning = { streaming: false };
	timeline.setLive(
		plannerLive(
			{
				intent: "Asked whether internal callers should bypass the limiter",
				output: "Should internal service-to-service calls bypass the limiter, or get their own higher quota?",
			},
			scaled(PLANNER_USAGE, 4 / 6),
			timeline.live(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_PLANNER_PROGRESS_ORDER),
		),
	);
	timeline.capture("planning (waiting for you)");
	timeline.wait(1_800);
	timeline.mainPlanning = { streaming: true };
	timeline.setLive(
		plannerLive(
			{ intent: "Submitting the draft plan", tool: "write", args: "xd://council" },
			scaled(PLANNER_USAGE, 5 / 6),
			timeline.live(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_PLANNER_PROGRESS_ORDER),
		),
	);
	timeline.capture("planning (drafting)");

	// Draft accepted: planner spend settles, round 1 launches.
	timeline.wait(BEAT_MS);
	timeline.mainPlanning = undefined;
	timeline.dropLive(COUNCIL_PLANNER_PROGRESS_ROUND, COUNCIL_PLANNER_PROGRESS_ORDER);
	manifest.plannerUsage = { ...PLANNER_USAGE };
	manifest.planVersions.push({
		version: 1,
		round: 0,
		kind: "draft",
		artifact: {
			url: councilArtifactUrl(COUNCIL_DEMO_RUN_ID, "draft.md"),
			sha256: FAKE_SHA256,
			bytes: COUNCIL_DEMO_PLAN.length,
		},
		createdAt: timeline.iso(),
	});
	recomputeUsage(manifest);
	startRound(timeline, 1);
	reviewBeat(timeline, 1, ROUND1_SCRIPTS, 0);
	timeline.capture("round 1 reviewing", roundStartCard(timeline, 1));

	let stillIndex = 0;
	for (let beat = 1; beat <= 9; beat++) {
		timeline.wait(BEAT_MS);
		reviewBeat(timeline, 1, ROUND1_SCRIPTS, beat);
		if (manifest.rounds[0]!.members.some(member => member.status === "running")) {
			const index = timeline.capture("round 1 reviewing");
			// Reviewer 1 mid-tool, Reviewer 2 retrying, Reviewer 3 just failed, Reviewer 4 queued.
			if (beat === 3) stillIndex = index;
			continue;
		}
		const settleCard = settleRound(timeline, 1);
		timeline.capture("round 1 settled", settleCard);
		break;
	}

	timeline.wait(BEAT_MS);
	adjudicate(timeline, 1, BEAT_MS);
	timeline.wait(BEAT_MS);
	settleAdjudication(timeline, 1, "round");
	manifest.state = "round-transition";
	timeline.capture("round transition");

	timeline.wait(1_200);
	startRound(timeline, 2);
	reviewBeat(timeline, 2, ROUND2_SCRIPTS, 0);
	timeline.capture("round 2 reviewing", roundStartCard(timeline, 2));
	for (let beat = 1; beat <= 6; beat++) {
		timeline.wait(BEAT_MS);
		reviewBeat(timeline, 2, ROUND2_SCRIPTS, beat);
		const settled = manifest.rounds[1]!.members.every(member => member.status !== "running");
		if (!settled) {
			timeline.capture("round 2 reviewing");
			continue;
		}
		const settleCard = settleRound(timeline, 2);
		timeline.capture("round 2 settled", settleCard);
		break;
	}

	timeline.wait(BEAT_MS);
	adjudicate(timeline, 2, BEAT_MS);
	timeline.wait(1_200);
	settleAdjudication(timeline, 2, "final");
	manifest.state = "publishing";
	timeline.capture("publishing");

	timeline.wait(1_200);
	manifest.state = manifest.degraded ? "completed-degraded" : "completed";
	manifest.timestamps.finishedAt = timeline.iso();
	manifest.published = {
		path: `${REPO_ROOT}/.omp/local/${OUTPUT_PATH}`,
		sha256: FAKE_SHA256,
		bytes: COUNCIL_DEMO_PLAN.length,
		publishedAt: timeline.iso(),
	};
	timeline.members = [];
	timeline.capture(councilStateLabel(manifest.state), councilDemoTerminalCard(manifest));

	return { frames: timeline.frames, stillIndex };
}

/** The `still` snapshot: the busiest round-1 frame, stamped as if the run started `elapsed` ago. */
export function buildCouncilDemoStill(nowMs: number): CouncilCoordinatorSnapshot {
	const probe = buildCouncilDemoRun(0);
	const atMs = probe.frames[probe.stillIndex]!.atMs;
	const run = buildCouncilDemoRun(nowMs - atMs);
	return run.frames[run.stillIndex]!.snapshot;
}

/** The completed run's final manifest, for the plan-review header's stats. */
export function buildCouncilDemoFinalManifest(nowMs: number): CouncilManifest {
	const probe = buildCouncilDemoRun(0);
	const run = buildCouncilDemoRun(nowMs - probe.frames.at(-1)!.atMs);
	return run.frames.at(-1)!.snapshot.manifest;
}

/** `cancel()`'s first visible step: the run says it is cancelling while children drain. */
export function councilDemoCancelling(snapshot: CouncilCoordinatorSnapshot, nowMs: number): CouncilCoordinatorSnapshot {
	const next = structuredClone(snapshot);
	next.manifest.state = "cancelling";
	next.manifest.timestamps.updatedAt = new Date(nowMs).toISOString();
	next.mainPlanning = undefined;
	return next;
}

/**
 * The interrupted terminal snapshot, as the coordinator's `#interrupt("cancel", …)` leaves it: running
 * rounds and slots interrupted, every live sample's spend folded into its durable bucket.
 */
export function councilDemoInterrupted(
	snapshot: CouncilCoordinatorSnapshot,
	nowMs: number,
): CouncilCoordinatorSnapshot {
	const manifest = structuredClone(snapshot.manifest);
	const now = new Date(nowMs).toISOString();
	for (const live of snapshot.members) {
		if (live.round === COUNCIL_PLANNER_PROGRESS_ROUND) {
			if (live.order === COUNCIL_PLANNER_PROGRESS_ORDER)
				manifest.plannerUsage = sum(manifest.plannerUsage, usageOf(live));
			else if (live.order === COUNCIL_ADJUDICATOR_PROGRESS_ORDER) {
				manifest.adjudicatorUsage = sum(manifest.adjudicatorUsage, usageOf(live));
			}
			continue;
		}
		const record = manifest.rounds[live.round - 1]?.members.find(member => member.order === live.order);
		if (record) record.usage = usageOf(live);
	}
	for (const round of manifest.rounds) {
		if (round.status !== "running") continue;
		round.status = "interrupted";
		round.finishedAt = now;
		for (const member of round.members) {
			if (member.status !== "running") continue;
			member.status = "interrupted";
			member.finishedAt = now;
			member.failureReason ??= CANCEL_REASON;
		}
	}
	manifest.state = "interrupted";
	manifest.failure = { phase: "cancel", reason: CANCEL_REASON, code: "COUNCIL_INTERRUPTED", time: now };
	manifest.timestamps.updatedAt = now;
	manifest.timestamps.finishedAt = now;
	manifest.timestamps.interruptedAt = now;
	recomputeUsage(manifest);
	return { manifest, members: [], mainTurnOwned: false };
}

// ─── Consult (convene tool card) ──────────────────────────────────────────────

export interface CouncilDemoToolResult {
	content: { type: "text"; text: string }[];
	details: ConveneToolDetails;
	isError?: boolean;
}

/** One convene card update: wait `delayMs`, then `updateResult(result, partial)`. */
export interface CouncilDemoConsultFrame {
	delayMs: number;
	partial: boolean;
	result: CouncilDemoToolResult;
}

export interface CouncilDemoConsult {
	toolCallId: string;
	args: ConveneToolParams;
	frames: CouncilDemoConsultFrame[];
}

const CONSULT_QUESTION =
	"Should the public API rate limiter key on the API key, the tenant, or the client IP, and should internal callers bypass it?";

interface ConsultScriptEntry {
	work?: LiveBeat;
	answer?: string;
	failure?: string;
}

const CONSULT_ANSWERS: Readonly<Record<string, string>> = {
	council1: [
		"**Key on the tenant id**, not the raw API key.",
		"",
		"- Keying on the key lets a tenant rotate keys to reset its quota.",
		"- Keep a coarse per-IP pre-check ahead of auth to shed floods before body parsing.",
		"- Internal callers: a separate, higher quota beats a bypass, which hides runaway jobs.",
	].join("\n"),
	council2: [
		"Tenant id for the quota, client IP only as a cheap first gate.",
		"",
		"1. `resolveApiKey` already returns `tenantId`; bucket on that.",
		"2. Do not trust `X-Forwarded-For` for an allowlist unless `trustProxy` is pinned to the load balancer CIDR.",
		"3. Give internal callers service keys and their own tier.",
	].join("\n"),
};

const CONSULT_SCRIPTS: Readonly<Record<string, readonly ConsultScriptEntry[]>> = {
	council1: [
		{ work: { intent: "Reading the auth middleware", tool: "read", args: "src/auth/keys.ts" } },
		{ work: { intent: "Checking key rotation", tool: "grep", args: "rotateKey|tenantId  src/auth/" } },
		{ work: { intent: "Checking key rotation", tool: "grep", args: "rotateKey|tenantId  src/auth/" } },
		{ work: { intent: "Reading the middleware order", tool: "read", args: "src/http/middleware/index.ts" } },
		{ work: { intent: "Writing the answer" } },
		{ answer: CONSULT_ANSWERS.council1 },
	],
	council2: [
		{ work: { intent: "Mapping the HTTP layer", tool: "glob", args: "src/http/**/*.ts" } },
		{ work: { intent: "Checking proxy trust", tool: "grep", args: "trustProxy  src/" } },
		{ work: { intent: "Reading the server config", tool: "read", args: "src/config/server.ts" } },
		{ work: { intent: "Reading the server config", tool: "read", args: "src/config/server.ts" } },
		{
			work: { intent: "Confirming the key resolver", tool: "lsp", args: "hover resolveApiKey  src/auth/keys.ts:41" },
		},
		{ work: { intent: "Writing the answer" } },
		{ answer: CONSULT_ANSWERS.council2 },
	],
	council3: [
		{ work: { intent: "Reading the auth middleware", tool: "read", args: "src/auth/keys.ts" } },
		{ work: { intent: "Finding Redis usage", tool: "grep", args: "redis\\.  src/" } },
		{ failure: R3_FAILURE },
	],
};

const CONSULT_USAGE: Readonly<Record<string, CouncilUsage>> = {
	council1: usage(6, 84_300, 0.512),
	council2: usage(5, 71_900, 0.244),
	council3: usage(2, 18_600, 0.081),
};

/**
 * The `consult` scenario: a convene tool card driven through kickoff, live rows, one failing
 * reviewer, the settled partial, and the final result — worded as `ConveneTool.execute` words them.
 */
export function buildCouncilDemoConsult(startedAtMs: number): CouncilDemoConsult {
	const reviewers = REVIEWERS.slice(0, 3);
	const delays = [0, 900, 1_100, 1_000, 1_100, 1_200, 1_100, 1_200, 400, 300];
	const frames: CouncilDemoConsultFrame[] = [];
	let atMs = 0;
	let members = reviewers.map((reviewer, index): ConveneMemberDetails => ({
		key: `r${index}`,
		label: councilRoleLabel(reviewer.role),
		kind: "reviewer",
		model: reviewer.model,
		effort: reviewer.effort,
		advisor: reviewer.advisor,
		status: "queued",
	}));
	const kickoffText = `Consulting ${reviewers.length} council reviewers: ${reviewers
		.map(reviewer => `${councilRoleLabel(reviewer.role)}=${reviewer.model}`)
		.join(", ")}.`;
	let progressText = kickoffText;
	const answers = new Map<string, string>();
	const failures = new Map<string, string>();
	const partial = (delayMs: number, text: string): void => {
		frames.push({
			delayMs,
			partial: true,
			result: {
				content: [{ type: "text", text }],
				details: { action: "consult", launched: reviewers.length, members },
			},
		});
	};
	partial(0, kickoffText);

	for (let beat = 0; beat < 7; beat++) {
		const delayMs = delays[beat + 1] ?? 1_000;
		atMs += delayMs;
		const nowMs = startedAtMs + atMs;
		members = members.map((row, index): ConveneMemberDetails => {
			const reviewer = reviewers[index]!;
			const script = CONSULT_SCRIPTS[reviewer.role] ?? [];
			const entry = script[beat];
			if (!entry || row.status === "succeeded" || row.status === "failed") return row;
			const final = CONSULT_USAGE[reviewer.role] ?? zeroCouncilUsage();
			const startedAt = row.startedAtMs ?? nowMs;
			const agentId = consultAgentId(reviewer.role);
			if (entry.answer !== undefined || entry.failure !== undefined) {
				if (entry.answer !== undefined) answers.set(reviewer.role, entry.answer);
				if (entry.failure !== undefined) failures.set(reviewer.role, entry.failure);
				return {
					...row,
					agentId,
					status: entry.answer !== undefined ? "succeeded" : "failed",
					tool: undefined,
					toolArgs: undefined,
					toolStartedAtMs: undefined,
					...final,
					startedAtMs: startedAt,
					durationMs: nowMs - startedAt,
					...(entry.failure !== undefined ? { error: entry.failure } : {}),
				};
			}
			const spent = scaled(final, (beat + 1) / script.length);
			const sameTool = row.tool === entry.work?.tool && row.toolArgs === entry.work?.args;
			return {
				...row,
				agentId,
				status: "running",
				tool: entry.work?.tool,
				toolArgs: entry.work?.args,
				toolStartedAtMs: entry.work?.tool ? (sameTool ? row.toolStartedAtMs : nowMs) : undefined,
				intent: entry.work?.intent,
				...spent,
				startedAtMs: startedAt,
			};
		});
		const running = members.find(row => row.status === "running" && row.tool);
		if (running) {
			progressText = `Consult in progress: ${running.label} running — ${running.tool}${running.toolArgs ? ` ${running.toolArgs}` : ""}`;
		}
		partial(delayMs, progressText);
	}

	const answered = answers.size;
	const elapsedS = Math.round(atMs / 1000);
	partial(delays[8] ?? 400, `Consult settled: ${answered} of ${reviewers.length} reviewers answered.`);

	const total = sum(...reviewers.map(reviewer => CONSULT_USAGE[reviewer.role]));
	const warnings = [`${councilRoleLabel("council3")} did not answer: xai 503 Service Unavailable (overloaded).`];
	const lines = [
		`${answered} of ${reviewers.length} council reviewers answered in ${elapsedS}s (${total.requests} requests, ${total.tokens} tokens, $${total.cost.toFixed(4)}).`,
		"Reviewers answered independently and did not see each other's replies; reconcile the disagreement yourself. They are read-only, so nothing below is verified.",
	];
	for (const reviewer of reviewers) {
		const answer = answers.get(reviewer.role);
		lines.push(
			"",
			`## ${councilRoleLabel(reviewer.role)} — ${reviewer.model}`,
			`Transcript: history://${consultAgentId(reviewer.role)}`,
			"",
			answer ?? `Did not answer: ${failures.get(reviewer.role) ?? "no reply"}`,
		);
	}
	lines.push("", "## Warnings", ...warnings.map(warning => `- ${warning}`));
	frames.push({
		delayMs: delays[9] ?? 300,
		partial: false,
		result: {
			content: [{ type: "text", text: lines.join("\n") }],
			details: {
				action: "consult",
				answered,
				launched: reviewers.length,
				warnings,
				cost: total.cost,
				usage: total,
				members,
			},
		},
	});
	return { toolCallId: "demo-convene-consult", args: { action: "consult", task: CONSULT_QUESTION }, frames };
}
