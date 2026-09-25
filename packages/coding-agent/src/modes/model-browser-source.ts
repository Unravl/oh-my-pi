import type { ModelHubSource } from "@oh-my-pi/pi-tui/overlays/model-hub";
import { parseCouncilConfig, resolveCouncilMemberSelector, isProjectScopedCouncilRoster } from "../council/config";
import { resolveModelRoleValue, rolePriorityDefaults } from "../config/model-resolver";
import { councilRoleLabel, getKnownRoleIds, getRoleInfo } from "../config/model-roles";
import { lookup as lookupSetting } from "../config/registry";
import type { Settings } from "../config/settings";

import {
	cfgCycleOrder,
	cfgDisabledProviders,
	cfgModelProviderOrder,
	cfgModelTags,
	cfgModelRoleStorage,
} from "../config/model-settings";
import { cfgDefaultThinkingLevel, cfgRetryFallbackChains } from "../session/settings";

/** Supply live model-overlay preferences and runtime resolution from the host. */
export function createModelBrowserSource(settings: Settings): ModelHubSource {
	return {
		get defaultThinkingLevel() {
			return cfgDefaultThinkingLevel.get(settings);
		},
		get modelProviderOrder() {
			return cfgModelProviderOrder.get(settings);
		},
		get knownRoleIds() {
			return getKnownRoleIds(settings);
		},
		get mruOrder() {
			return settings.getStorage()?.getModelUsageOrder() ?? [];
		},
		get modelPerf() {
			return settings.getStorage()?.getModelPerf() ?? new Map();
		},
		get disabledProviders() {
			return cfgDisabledProviders.get(settings);
		},
		get fallbackChains() {
			return cfgRetryFallbackChains.get(settings);
		},
		get modelRoleStorage() {
			return cfgModelRoleStorage.get(settings);
		},
		get cycleOrder() {
			return cfgCycleOrder.get(settings);
		},
		get modelTags() {
			const defs = cfgModelTags.get(settings);
			return Object.fromEntries(Object.entries(defs).map(([role, def]) => [role, def.name]));
		},
		getModelRole: role => settings.getModelRole(role),
		getProjectModelRole: role => settings.getProjectModelRole(role),
		getGlobalModelRole: role => settings.getGlobalModelRole(role),
		getModelRoleSource: role => settings.getModelRoleSource(role),
		getRoleInfo: role => getRoleInfo(role, settings),
		defaultRoleChain: role => rolePriorityDefaults(role),
		resolveRoleValue: (value, models, roleLookup) => resolveModelRoleValue(value, models, { settings, roleLookup }),
		getRawValue: path => {
			const inspection = settings.getRawSetting(path);
			if (inspection.configured) return inspection.value;
			const setting = lookupSetting(path);
			if (!setting) throw new Error(`Unknown setting "${path}"`);
			return setting.get(settings);
		},
		getRawSetting: (path, scope) => {
			const inspection = settings.getRawSetting(path, scope ?? "effective");
			if (!inspection.configured) return { configured: false, value: undefined };
			return { configured: true, value: inspection.value, blockedByParent: inspection.blockedByParent };
		},
		getModelRoleProvenance: role => settings.getModelRoleSource(role),
		getProjectSettingSource: path => settings.getProjectSettingSource(path),
		getGlobalConfigPath: () => settings.getGlobalConfigPath(),
		parseCouncilConfig: () => parseCouncilConfig(settings),
		resolveCouncilMemberSelector: role => resolveCouncilMemberSelector(settings, role),
		isProjectScopedCouncilRoster: () => isProjectScopedCouncilRoster(settings),
		councilRoleLabel: role => councilRoleLabel(role),
	};
}
