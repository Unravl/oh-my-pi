/** FORK(gpt-6-seeds): local-only catalog-generation passes, called from `generate-models.ts`. */
import { CODEX_REMOTE_COMPACTION } from "../src/discovery/codex";
import type { ModelSpec } from "../src/types";

/**
 * Live Codex discovery stamps this provider-uniform transport config on every
 * row it emits; seed-authored and previous-snapshot rows that predate it
 * (e.g. the gpt-6-sol/gpt-6-luna seeds) would otherwise silently lose native
 * compaction.
 */
export function applyCodexTransportDefaults(models: readonly ModelSpec[]): ModelSpec[] {
	return models.map(model => {
		if (
			model.provider !== "openai-codex" ||
			model.api !== "openai-codex-responses" ||
			model.reasoning === false ||
			model.remoteCompaction != null
		) {
			return model;
		}
		return { ...model, remoteCompaction: CODEX_REMOTE_COMPACTION };
	});
}
