/**
 * FORK(inferhub): InferHub router model manager (local-only provider).
 * Registered through `descriptors.fork.ts`; wire constants live in
 * `../wire/inferhub.ts`, deployment contract in `compat/rules/providers/inferhub.kdl`.
 */
import { fetchOpenAICompatibleModels, type OpenAICompatibleModelRecord } from "../discovery/openai-compatible";
import { Effort, THINKING_EFFORTS } from "../effort";
import type { ModelManagerOptions } from "../model-manager";
import type { FetchImpl, ModelSpec, ThinkingConfig } from "../types";
import { isRecord, toNumber, toPositiveNumber } from "../utils";
import { normalizeInferHubBaseUrl } from "../wire/inferhub";
import { resolveModelCacheProviderId } from "./cache-provider-id";

/**
 * Configuration for the InferHub model manager.
 *
 * `baseUrl` overrides the router root for tests and self-hosted proxies; a
 * value that omits the `/v1` surface gains one, so a host-only override
 * behaves like every sibling provider's.
 */
export interface InferHubModelManagerConfig {
	apiKey?: string;
	baseUrl?: string;
	fetch?: FetchImpl;
}

/**
 * InferHub's `/v1/models` row shape, verified live against api.inferhub.dev
 * (2026-09-18). The router mixes two kinds of rows: routable models carrying
 * `pricing`, limits, `modality` and usually an `upstream_label`, and the
 * `owned_by: "alias"` routing-combo rows that publish an id and nothing else.
 * Prefixed ids (`<prefix>/<id>`) additionally advertise the `reasoning_effort`
 * values they accept in `reasoning_levels`.
 */
interface InferHubModelRecord extends OpenAICompatibleModelRecord {
	pricing?: unknown;
	max_output_tokens?: unknown;
	input_token_limit?: unknown;
	modality?: unknown;
	output_modality?: unknown;
	reasoning_levels?: unknown;
	upstream_label?: unknown;
}

/** Whether a comma-separated wire modality list names `token`. */
function hasInferHubModalityToken(value: unknown, token: string): boolean {
	if (typeof value !== "string") return false;
	return value.split(",").some(entry => entry.trim() === token);
}

/**
 * InferHub bills per ask and publishes what it will charge as
 * `min_ask_in`/`min_ask_out`, in per-million-token USD. `usage.cost` was
 * verified to equal those two rates x tokens exactly (2026-09-18, two
 * independent probes), while the sibling `official_*` and `asks_*` fields are
 * references rather than what a request pays. Rates pass through unscaled, and
 * `toPositiveNumber` is unusable here: a free ask is a legitimate zero rate,
 * not a missing value. The router publishes no cache tier at all, so both
 * cache rates stay zero instead of borrowing another host's numbers.
 */
function toInferHubRate(value: unknown): number {
	const parsed = toNumber(value);
	return parsed !== undefined && parsed >= 0 ? parsed : 0;
}

/**
 * Rungs the router accepts on every reasoning route, whether or not the row
 * lists them in `reasoning_levels`.
 */
const INFERHUB_TOP_EFFORTS: readonly Effort[] = [Effort.XHigh, Effort.Max];

/**
 * Build the effort ladder from the row's advertised `reasoning_levels` plus
 * {@link INFERHUB_TOP_EFFORTS}. The router answers 200 to an effort it never
 * advertised and ignores it silently, so the advertised vocabulary stays
 * authoritative for every other rung: only `xhigh` and `max` are added, in
 * canonical order, and a row naming no recognized rung still gets no dial.
 */
function resolveInferHubThinking(reasoningLevels: unknown): ThinkingConfig | undefined {
	if (!Array.isArray(reasoningLevels)) return undefined;
	const advertised = THINKING_EFFORTS.filter(effort => reasoningLevels.includes(effort));
	if (advertised.length === 0) return undefined;
	const efforts = THINKING_EFFORTS.filter(
		effort => advertised.includes(effort) || INFERHUB_TOP_EFFORTS.includes(effort),
	);
	return { mode: "effort", efforts };
}

/**
 * InferHub's router catalog. `/v1/models` requires a credential — it answers
 * 401 both anonymously and for a rejected key — so discovery only runs once
 * one is configured, and the live snapshot is authoritative: a model the
 * router stops serving is pruned rather than kept alive by a stale bundled
 * row, and a re-priced ask is picked up on the next fetch.
 */
export function inferHubModelManagerOptions(
	config?: InferHubModelManagerConfig,
): ModelManagerOptions<"openai-completions"> {
	const baseUrl = normalizeInferHubBaseUrl(config?.baseUrl);
	const apiKey = config?.apiKey;
	return {
		providerId: "inferhub",
		cacheProviderId: resolveModelCacheProviderId("inferhub", { baseUrl }),
		dynamicModelsAuthoritative: true,
		// Without a key this request can only 401, so it is omitted entirely
		// rather than fired and discarded on every startup.
		...(apiKey && {
			fetchDynamicModels: () =>
				fetchOpenAICompatibleModels({
					api: "openai-completions",
					provider: "inferhub",
					baseUrl,
					apiKey,
					mapModel: (
						entry: OpenAICompatibleModelRecord,
						defaults: ModelSpec<"openai-completions">,
					): ModelSpec<"openai-completions"> | null => {
						const record = entry as InferHubModelRecord;
						const pricing = isRecord(record.pricing) ? record.pricing : undefined;
						// The `owned_by: "alias"` routing-combo rows publish no pricing,
						// limits or modality, so a catalog row built from one would
						// advertise a zeroed tariff and unknown capabilities.
						if (!pricing) return null;
						// The bundled catalog carries no image-output models, and any
						// modality token is authoritative about what a row can emit.
						if (hasInferHubModalityToken(record.output_modality, "image")) return null;
						const thinking = resolveInferHubThinking(record.reasoning_levels);
						const label = typeof record.upstream_label === "string" ? record.upstream_label.trim() : "";
						return {
							...defaults,
							name: label.length > 0 ? label : defaults.name,
							// A row that advertises a ladder reasons; a row the router
							// leaves silent gets no dial rather than a claim about it.
							reasoning: Array.isArray(record.reasoning_levels) && record.reasoning_levels.length > 0,
							...(thinking && { thinking }),
							input: hasInferHubModalityToken(record.modality, "image") ? ["text", "image"] : ["text"],
							contextWindow: toPositiveNumber(record.input_token_limit, defaults.contextWindow),
							maxTokens: toPositiveNumber(record.max_output_tokens, defaults.maxTokens),
							cost: {
								input: toInferHubRate(pricing.min_ask_in),
								output: toInferHubRate(pricing.min_ask_out),
								cacheRead: 0,
								cacheWrite: 0,
							},
						};
					},
					fetch: config?.fetch,
				}),
		}),
	};
}
