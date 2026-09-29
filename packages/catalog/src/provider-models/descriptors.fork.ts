/**
 * FORK: model-manager factories for local-only catalog providers, spread into
 * `MODEL_MANAGER_FACTORIES` in `descriptors.ts`. Each provider's catalog entry
 * comes from its `compat/rules/providers/<id>.kdl`.
 */
import type { KnownProvider } from "../compat/provider-ids";
import type { ModelManagerOptions } from "../model-manager";
import type { Api } from "../types";
import type { ModelManagerConfig } from "./descriptor-types";
import { inferHubModelManagerOptions } from "./inferhub";

export const FORK_MODEL_MANAGER_FACTORIES: Readonly<
	Partial<Record<KnownProvider, (config: ModelManagerConfig) => ModelManagerOptions<Api>>>
> = {
	inferhub: config => inferHubModelManagerOptions(config),
};
