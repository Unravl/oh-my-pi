/**
 * FORK(council): the Council settings the /models hub's roster editor reads. Local-only;
 * `model-browser-source.ts` attaches it as the source's `council` member.
 */
import type { ModelHubCouncilSource } from "@oh-my-pi/pi-tui/overlays/model-hub.fork";
import { isProjectScopedCouncilRoster, parseCouncilConfig, resolveCouncilMemberSelector } from "../council/config";
import { councilRoleLabel } from "../config/model-roles.fork";
import { cfgModelTags } from "../config/model-settings";
import { lookup as lookupSetting } from "../config/registry";
import type { Settings } from "../config/settings";

/** Live Council settings for the model hub; every read goes to `settings` at call time. */
export function createCouncilHubSource(settings: Settings): ModelHubCouncilSource {
	return {
		get modelTags() {
			const defs = cfgModelTags.get(settings);
			return Object.fromEntries(Object.entries(defs).map(([role, def]) => [role, def.name]));
		},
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
		getProjectSettingSource: path => settings.getProjectSettingSource(path),
		getGlobalConfigPath: () => settings.getGlobalConfigPath(),
		parseCouncilConfig: () => parseCouncilConfig(settings),
		resolveCouncilMemberSelector: role => resolveCouncilMemberSelector(settings, role),
		isProjectScopedCouncilRoster: () => isProjectScopedCouncilRoster(settings),
		councilRoleLabel,
	};
}
