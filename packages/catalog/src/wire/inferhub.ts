/**
 * InferHub router endpoint, shared so a host migration — or a self-hosted
 * proxy override — touches a single module.
 */
export const INFERHUB_API_BASE_URL = "https://api.inferhub.dev/v1";

/**
 * Resolve a configured InferHub base URL onto the router's `/v1` surface.
 *
 * Every consumer must agree on this, because they key different things off the
 * result: inference and discovery target it, and the model cache namespace is
 * resolved from it — the registry resolves that namespace from the raw
 * configured value while the model manager resolves it from this function's
 * output, so both must land on one name. Two copies of the rule that disagreed
 * for a blank value — one reading it as absent and using the canonical host,
 * the other producing a bare `/v1` — would silently split inference and
 * caching across different endpoints.
 *
 * A blank or whitespace-only value therefore means "not configured" and
 * resolves to the canonical host; anything else keeps its host and gains the
 * `/v1` segment if it omits one.
 */
export function normalizeInferHubBaseUrl(baseUrl?: string): string {
	const trimmed = baseUrl?.trim().replace(/\/+$/, "");
	if (!trimmed) return INFERHUB_API_BASE_URL;
	return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}
