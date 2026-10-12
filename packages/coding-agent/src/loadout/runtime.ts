/**
 * Session loadout runtime (plan Step 5): applies a loadout to one main session's settings, freezes
 * it there through the settings write guard, journals the tab's loadout state, and applies the
 * resume rules (plan Step 6).
 *
 * Ownership: every role the active loadout pins (its model rows plus the session-only dependency
 * pins) lives in `#owned` and is written as a runtime `modelRoles` override (null = tombstone that
 * hides project/global assignments). Frozen settings are held as runtime overrides. Writes from the
 * rest of omp are redirected by the guard so they stay session-only; the coalesced listeners then
 * record the deviation as a new `current` state.
 */
import type { Model } from "@oh-my-pi/pi-ai";
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { type ConfiguredThinkingLevel, parseConfiguredThinkingLevel } from "@oh-my-pi/pi-tui/thinking";
import { setStatusLineLoadoutTag } from "@oh-my-pi/pi-tui/status-line/loadout-tag.fork";
import { isRecord, logger } from "@oh-my-pi/pi-utils";
import { cfgAdvisorEnabled } from "../advisor/settings";
import { acquireModelRoleMutation } from "../config/model-presets";
import { resolveModelRoleValue } from "../config/model-resolver";
import { cfgModelRoles } from "../config/model-settings";
import type { AnySetting } from "../config/registry";
import type { Settings } from "../config/settings";
import { type SettingsWriteGuard, setSettingsWriteGuard } from "../config/settings.fork";
import {
	cfgCouncilAdvisorAdjudicator,
	cfgCouncilAdvisorReviewers,
	cfgCouncilMembers,
	cfgCouncilRounds,
} from "../council/settings";
import type { AgentSession } from "../session/agent-session";
import { cfgCompactionThresholdTokens } from "../session/context-settings";
import { cfgDefaultThinkingLevel } from "../session/settings";
import { isPristine, latestLoadoutEntry, noRestorableModel } from "./journal";
import { cfgLoadoutSubagentAdvisors } from "./settings";
import { LoadoutStore, type LoadoutStoreSnapshot } from "./store";
import { LOADOUT_STATUS_KEY, type LoadoutEntryData, type LoadoutState } from "./types";
import {
	computeDependencyPins,
	loadoutRequiredRoles,
	loadoutRoleLabel,
	loadoutStateEqual,
	readEffectiveState,
} from "./values";

export interface LoadoutUiSink {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
}

export interface ActiveLoadout {
	readonly name: string;
	readonly base: LoadoutState;
	readonly current: LoadoutState;
	readonly modified: boolean;
}

interface ActiveState {
	name: string;
	base: LoadoutState;
	current: LoadoutState;
}

/** A live default switch deferred until `switchSession` has restored the resumed session's model. */
interface PendingLiveSwitch {
	name: string;
	selector: string;
	models: Readonly<Record<string, string | null>>;
}

/** Settings a loadout freezes besides model roles, with their session-only notice labels. */
const FROZEN_SETTINGS: ReadonlyMap<AnySetting, string> = new Map<AnySetting, string>([
	[cfgAdvisorEnabled, "Advisor"],
	[cfgCompactionThresholdTokens, "Compaction Token Limit"],
	[cfgCouncilMembers, "Council roster"],
	[cfgCouncilRounds, "Council review rounds"],
	[cfgCouncilAdvisorReviewers, "Council reviewer advisors"],
	[cfgCouncilAdvisorAdjudicator, "Council adjudicator advisor"],
	[cfgLoadoutSubagentAdvisors, "Subagent advisors"],
	[cfgDefaultThinkingLevel, "Default thinking level"],
]);

const runtimes = new WeakMap<AgentSession, LoadoutRuntime>();
/** Runtime whose guard is installed on a settings instance, so a disposed session never removes a newer one. */
const guardOwners = new WeakMap<Settings, LoadoutRuntime>();

/** The loadout runtime of a main session, created (and its guard installed) on first use. */
export function loadoutRuntimeFor(session: AgentSession): LoadoutRuntime {
	let runtime = runtimes.get(session);
	if (!runtime) {
		runtime = new LoadoutRuntime(session);
		runtimes.set(session, runtime);
	}
	return runtime;
}

/**
 * The runtime the loadout extension attached to a session. Never creates one,
 * because creation installs the settings write guard.
 */
export function findLoadoutRuntime(session: AgentSession): LoadoutRuntime | undefined {
	return runtimes.get(session);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** A raw `modelRoles` entry as the loadout records it: a selector, or null for unassigned. */
function roleValueOf(value: unknown): string | null {
	if (typeof value === "string") return value.length > 0 ? value : null;
	if (Array.isArray(value) && value.length > 0 && value.every(entry => typeof entry === "string")) {
		return value.join(",");
	}
	return null;
}

export class LoadoutRuntime {
	readonly store: LoadoutStore;
	readonly #session: AgentSession;
	readonly #settings: Settings;
	/** The session's own `setAdvisorEnabled`, bypassing the mirroring wrapper. */
	readonly #setAdvisorFlag: (enabled: boolean) => boolean;
	#ui: LoadoutUiSink | undefined;
	#appendEntry: ((data: LoadoutEntryData) => void) | undefined;
	#active: ActiveState | undefined;
	/** Every pinned role (model rows + dependency pins) with its current value. */
	#owned = new Map<string, string | null>();
	/** Runtime-layer value of each owned role before it was first pinned; undefined = none. */
	#baseRoles = new Map<string, string | undefined>();
	/** Runtime-layer value of each frozen setting before activation; undefined = none. */
	#baseSettings = new Map<AnySetting, unknown>();
	/** True while the runtime itself writes settings: every guard method passes the write through. */
	#bypass = false;
	#serial: Promise<void> = Promise.resolve();
	#pendingLiveSwitch: PendingLiveSwitch | undefined;
	#notices = new Set<string>();

	constructor(session: AgentSession) {
		const settings = session.settings;
		this.#session = session;
		this.#settings = settings;
		this.store = LoadoutStore.forSettings(settings);

		setSettingsWriteGuard(settings, this.#createGuard());
		guardOwners.set(settings, this);
		session.addDisposer(() => {
			if (guardOwners.get(settings) !== this) return;
			guardOwners.delete(settings);
			setSettingsWriteGuard(settings, undefined);
		});

		const watched: AnySetting[] = [cfgModelRoles, ...FROZEN_SETTINGS.keys()];
		for (const setting of watched) setting.listen(session, () => this.#onFrozenValueChanged());

		// Instance wrappers (no upstream hook): `/advisor` flips a session-only flag without a settings
		// write, and switchSession restores model + thinking after `session_switch` fires.
		const setAdvisorEnabled = session.setAdvisorEnabled.bind(session);
		const toggleAdvisorEnabled = session.toggleAdvisorEnabled.bind(session);
		const switchSession = session.switchSession.bind(session);
		this.#setAdvisorFlag = setAdvisorEnabled;
		session.setAdvisorEnabled = enabled => {
			const running = setAdvisorEnabled(enabled);
			this.#mirrorAdvisorFlag();
			return running;
		};
		session.toggleAdvisorEnabled = () => {
			const running = toggleAdvisorEnabled();
			this.#mirrorAdvisorFlag();
			return running;
		};
		session.switchSession = async (sessionPath, options) => {
			let switched: boolean;
			try {
				switched = await switchSession(sessionPath, options);
			} catch (error) {
				this.#pendingLiveSwitch = undefined;
				try {
					await this.reattachForResume({ allowLiveSwitch: false });
				} catch (reattachError) {
					logger.warn("Loadout: re-attach after a failed session switch failed", {
						error: errorMessage(reattachError),
					});
				}
				throw error;
			}
			if (switched) await this.#serialized(() => this.#reconcileAfterSwitch());
			else this.#pendingLiveSwitch = undefined;
			return switched;
		};
	}

	setUi(ui: LoadoutUiSink, appendEntry: (data: LoadoutEntryData) => void): void {
		this.#ui = ui;
		this.#appendEntry = appendEntry;
		this.#refreshStatus();
	}

	get active(): ActiveLoadout | undefined {
		const active = this.#active;
		if (!active) return undefined;
		return {
			name: active.name,
			base: active.base,
			current: active.current,
			modified: !loadoutStateEqual(active.base, active.current),
		};
	}

	activate(name: string, opts: { switchLiveModel: boolean; announce: boolean }): Promise<boolean> {
		return this.#serialized(() => this.#activate(name, opts));
	}

	applyRecorded(
		name: string,
		base: LoadoutState,
		current: LoadoutState,
		opts: { switchLiveModel: boolean },
	): Promise<void> {
		return this.#serialized(() => this.#applyRecorded(name, base, current, opts));
	}

	deactivate(opts: { record: boolean; switchLiveModel: boolean; announce: boolean }): Promise<void> {
		return this.#serialized(() => this.#deactivate(opts));
	}

	/** Resume rules (plan Step 6) against the currently active session file. */
	reattachForResume(opts: { allowLiveSwitch: boolean }): Promise<void> {
		return this.#serialized(async () => {
			await this.#reattach(opts.allowLiveSwitch);
		});
	}

	/**
	 * `session_switch` reason "resume": apply the target file's resume rules now with no live switch
	 * (so its pinned `defaultThinkingLevel` is in place before switchSession's restore reads it), and
	 * stash any wanted live default switch for the `switchSession` wrapper to perform after the restore.
	 */
	prepareResumeSwitch(): Promise<void> {
		return this.#serialized(async () => {
			this.#pendingLiveSwitch = undefined;
			const wantsLive = await this.#reattach(false);
			const active = this.#active;
			const selector = active?.current.values.models.default;
			if (wantsLive && active && typeof selector === "string") {
				this.#pendingLiveSwitch = { name: active.name, selector, models: active.current.values.models };
			}
		});
	}

	/** Make the current state the baseline (after `/loadout save`), journal it, refresh the footer. */
	rebaseline(): void {
		const active = this.#active;
		if (!active) return;
		this.#active = { name: active.name, base: active.current, current: active.current };
		this.recordCurrentState();
		this.#refreshStatus();
	}

	/** Append an entry mirroring the tab state. */
	recordCurrentState(): void {
		const active = this.#active;
		this.#appendEntry?.(
			active
				? { v: 1, active: true, name: active.name, base: active.base, current: active.current }
				: { v: 1, active: false },
		);
	}

	/** Append `recordCurrentState()` when the branch's latest loadout entry (missing ≡ inactive) differs from the tab state. */
	syncJournal(): void {
		const entry = latestLoadoutEntry(this.#session.sessionManager);
		const recorded = entry?.active ? entry : undefined;
		const active = this.#active;
		const inSync = active
			? recorded !== undefined &&
				recorded.name === active.name &&
				loadoutStateEqual(recorded.current, active.current)
			: recorded === undefined;
		if (!inSync) this.recordCurrentState();
	}

	// ─────────────────────────────────────────────────────────────────────────
	// Serialized operations (private variants compose without re-entering the chain)
	// ─────────────────────────────────────────────────────────────────────────

	#serialized<T>(op: () => Promise<T>): Promise<T> {
		const run = this.#serial.then(op);
		this.#serial = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	async #activate(name: string, opts: { switchLiveModel: boolean; announce: boolean }): Promise<boolean> {
		let snapshot: LoadoutStoreSnapshot;
		try {
			snapshot = await this.store.read();
		} catch (error) {
			this.#notify(`Loadout "${name}" not applied: ${errorMessage(error)}.`, "error");
			return false;
		}
		const values = snapshot.loadouts.get(name);
		if (!values) {
			const reason = snapshot.invalid.get(name);
			const names = [...snapshot.loadouts.keys()].join(", ");
			this.#notify(
				reason !== undefined
					? `Loadout "${name}" is invalid: ${reason}`
					: `Unknown loadout "${name}". Loadouts: ${names}`,
				"error",
			);
			return false;
		}
		const selector = values.models.default;
		const switchLive = opts.switchLiveModel && typeof selector === "string";
		const release = await acquireModelRoleMutation();
		try {
			// Pre-resolve the Default before writing anything, like applyModelPresetLocked.
			if (switchLive) {
				const live = this.#resolveLiveDefault(selector, values.models);
				if (typeof live === "string") {
					this.#notify(`Loadout "${name}" not applied: ${live}.`, "error");
					return false;
				}
			}
			const state: LoadoutState = {
				values,
				pins: {
					roles: computeDependencyPins(values, this.#settings),
					defaultThinkingLevel: cfgDefaultThinkingLevel.get(this.#settings),
				},
			};
			this.#applyState(name, state, state);
			if (switchLive) {
				await this.#switchLiveDefault(
					selector,
					values.models,
					`Loadout "${name}" applied, but switching the live model failed: `,
				);
			}
		} finally {
			release();
		}
		this.recordCurrentState();
		this.#refreshStatus();
		if (opts.announce) this.#notify(`Loadout "${name}" active.`, "info");
		return true;
	}

	async #applyRecorded(
		name: string,
		base: LoadoutState,
		current: LoadoutState,
		opts: { switchLiveModel: boolean },
	): Promise<void> {
		const release = await acquireModelRoleMutation();
		try {
			this.#applyState(name, base, current);
			// Pin the roles the recorded selectors now resolve through that the recording lacks; the
			// recorded states themselves are applied as validated.
			const pins = computeDependencyPins(current.values, this.#settings, current.pins.roles);
			const missing = Object.keys(pins).filter(role => !Object.hasOwn(current.pins.roles, role));
			if (missing.length > 0) {
				this.#bypassed(() => {
					for (const role of missing) this.#own(role, pins[role]);
					this.#writeRuntimeRoles();
				});
			}
			const selector = current.values.models.default;
			if (opts.switchLiveModel && typeof selector === "string") {
				await this.#switchLiveDefault(
					selector,
					current.values.models,
					`Loadout "${name}" applied, but switching the live model failed: `,
				);
			}
		} finally {
			release();
		}
		this.#refreshStatus();
	}

	async #deactivate(opts: { record: boolean; switchLiveModel: boolean; announce: boolean }): Promise<void> {
		const active = this.#active;
		if (!active) return;
		const settings = this.#settings;
		const release = await acquireModelRoleMutation();
		try {
			this.#bypassed(() => {
				this.#releaseRoles([...this.#owned.keys()]);
				for (const setting of FROZEN_SETTINGS.keys()) {
					const base = this.#baseSettings.get(setting);
					if (base !== undefined) settings.writeValue(setting, base, "override");
					else settings.clearOverrideValue(setting);
				}
				const enabled = cfgAdvisorEnabled.get(settings);
				if (this.#session.isAdvisorEnabled() !== enabled) this.#setAdvisorFlag(enabled);
				this.#active = undefined;
				this.#owned.clear();
				this.#baseRoles.clear();
				this.#baseSettings.clear();
			});
			const selector = settings.getModelRole("default");
			if (opts.switchLiveModel && selector) {
				await this.#switchLiveDefault(
					selector,
					{},
					`Loadout "${active.name}" unloaded, but switching the live model failed: `,
				);
			}
		} finally {
			release();
		}
		if (opts.record) this.recordCurrentState();
		this.#refreshStatus();
		if (opts.announce) this.#notify(`Loadout "${active.name}" unloaded.`, "info");
	}

	/**
	 * Resume rules (plan Step 6) for the current session file; `allowLiveSwitch` gates switching the
	 * live model. Returns whether the rules want a live default switch, independent of that gate.
	 */
	async #reattach(allowLiveSwitch: boolean): Promise<boolean> {
		const sm = this.#session.sessionManager;
		const entry = latestLoadoutEntry(sm);
		if (entry?.active) {
			const wantsLive = noRestorableModel(sm);
			await this.#applyRecorded(entry.name, entry.base, entry.current, {
				switchLiveModel: allowLiveSwitch && wantsLive,
			});
			return wantsLive;
		}
		if (!entry) {
			let defaultName: string | undefined;
			try {
				defaultName = (await this.store.read()).defaultName;
			} catch (error) {
				logger.warn("Loadout: cannot read loadout definitions", {
					path: this.store.filePath,
					error: errorMessage(error),
				});
			}
			if (defaultName) {
				const wantsLive = isPristine(sm) || noRestorableModel(sm);
				const activated = await this.#activate(defaultName, {
					switchLiveModel: allowLiveSwitch && wantsLive,
					announce: false,
				});
				return activated && wantsLive;
			}
		}
		await this.#deactivate({ record: false, switchLiveModel: false, announce: false });
		return false;
	}

	/** After a successful in-process resume: run the live default switch `prepareResumeSwitch` deferred. */
	async #reconcileAfterSwitch(): Promise<void> {
		const pending = this.#pendingLiveSwitch;
		this.#pendingLiveSwitch = undefined;
		if (!pending || this.#active?.name !== pending.name) return;
		await this.#switchLiveDefault(
			pending.selector,
			pending.models,
			`Loadout "${pending.name}" applied, but switching the live model failed: `,
		);
	}

	// ─────────────────────────────────────────────────────────────────────────
	// Live model
	// ─────────────────────────────────────────────────────────────────────────

	/**
	 * The model + thinking selector `selector` resolves to, or an error reason. Roles in `models`
	 * resolve against those values (the state about to be written); others against the settings.
	 */
	#resolveLiveDefault(
		selector: string,
		models: Readonly<Record<string, string | null>>,
	): { model: Model; thinkingLevel: ConfiguredThinkingLevel | undefined } | string {
		const session = this.#session;
		const settings = this.#settings;
		const candidates =
			session.scopedModels.length > 0
				? session.scopedModels.map(entry => entry.model)
				: session.getAvailableModels();
		const resolved = resolveModelRoleValue(selector, candidates, {
			settings,
			roleLookup: {
				getModelRole: role =>
					Object.hasOwn(models, role) ? (models[role] ?? undefined) : settings.getModelRole(role),
			},
		});
		if (!resolved.model) return `default model \`${selector}\` is not available`;
		if (!session.modelRegistry.hasConfiguredAuth(resolved.model)) {
			return `no credentials for ${resolved.model.provider}/${resolved.model.id}`;
		}
		// Like applyModelPresetLocked: without an explicit `:level`, the (pinned) default thinking level applies.
		return {
			model: resolved.model,
			thinkingLevel: resolved.explicitThinkingLevel
				? resolved.thinkingLevel
				: parseConfiguredThinkingLevel(cfgDefaultThinkingLevel.get(settings)),
		};
	}

	/** Switch the live model to `selector` (mirrors applyModelPresetLocked); failures warn with `failurePrefix`. */
	async #switchLiveDefault(
		selector: string,
		models: Readonly<Record<string, string | null>>,
		failurePrefix: string,
	): Promise<void> {
		try {
			const live = this.#resolveLiveDefault(selector, models);
			if (typeof live === "string") {
				this.#notify(`${failurePrefix}${live}`, "warning");
				return;
			}
			const session = this.#session;
			const current = session.model;
			if (
				!current ||
				current.provider !== live.model.provider ||
				current.id !== live.model.id ||
				current.api !== live.model.api
			) {
				await session.setModel(live.model, "default", { persist: false });
			}
			// setModel keeps or re-derives the level; an explicit selector level decides instead.
			if (live.thinkingLevel !== undefined && live.thinkingLevel !== ThinkingLevel.Inherit) {
				session.setThinkingLevel(live.thinkingLevel);
			}
		} catch (error) {
			this.#notify(`${failurePrefix}${errorMessage(error)}`, "warning");
		}
	}

	// ─────────────────────────────────────────────────────────────────────────
	// Settings state (synchronous; every write runs under #bypass)
	// ─────────────────────────────────────────────────────────────────────────

	#bypassed(apply: () => void): void {
		const previous = this.#bypass;
		this.#bypass = true;
		try {
			apply();
		} finally {
			this.#bypass = previous;
		}
	}

	/**
	 * Apply `current` to the settings and make it the active state, in one synchronous block so the
	 * coalesced listeners only ever observe values equal to `#active.current`.
	 */
	#applyState(name: string, base: LoadoutState, current: LoadoutState): void {
		const settings = this.#settings;
		const { values, pins } = current;
		this.#bypassed(() => {
			if (!this.#active) {
				this.#baseSettings.clear();
				for (const setting of FROZEN_SETTINGS.keys()) {
					this.#baseSettings.set(
						setting,
						setting.provenance(settings) === "runtime" ? setting.get(settings) : undefined,
					);
				}
				this.#baseRoles.clear();
			}
			const next = new Map(Object.entries({ ...pins.roles, ...values.models }));
			const released = [...this.#owned.keys()].filter(role => !next.has(role));
			if (released.length > 0) this.#releaseRoles(released);
			for (const [role, value] of next) this.#own(role, value);
			this.#writeRuntimeRoles();

			cfgCouncilMembers.override(settings, structuredClone(values.councilMembers));
			cfgCouncilRounds.override(settings, values.councilRounds);
			cfgCouncilAdvisorReviewers.override(settings, values.councilAdvisor.reviewers);
			cfgCouncilAdvisorAdjudicator.override(settings, values.councilAdvisor.adjudicator);
			cfgCompactionThresholdTokens.override(settings, values.compactionTokenLimit);
			cfgLoadoutSubagentAdvisors.override(settings, values.subagentAdvisors ? "on" : "off");
			cfgDefaultThinkingLevel.override(settings, pins.defaultThinkingLevel);
			cfgAdvisorEnabled.override(settings, values.advisor);
			if (this.#session.isAdvisorEnabled() !== values.advisor) this.#setAdvisorFlag(values.advisor);
			this.#active = { name, base, current };
		});
	}

	/** Pin `role` at `value`, recording its pre-loadout runtime value the first time it is owned. */
	#own(role: string, value: string | null): void {
		if (!this.#baseRoles.has(role)) {
			const settings = this.#settings;
			this.#baseRoles.set(
				role,
				settings.getModelRoleProvenance(role) === "runtime" ? settings.getModelRole(role) : undefined,
			);
		}
		this.#owned.set(role, value);
	}

	/** Runtime-layer roles the loadout does not own (`--slow`, temporary overrides, …). */
	#nonOwnedRuntimeRoles(): Record<string, string | null> {
		const settings = this.#settings;
		const roles: Record<string, string | null> = {};
		for (const [role, value] of Object.entries(settings.getModelRoles())) {
			if (value === undefined || this.#owned.has(role)) continue;
			if (settings.getModelRoleProvenance(role) !== "runtime") continue;
			roles[role] = value;
		}
		return roles;
	}

	/**
	 * Replace the runtime `modelRoles` layer with `nonOwned` plus every owned pin. Replaces
	 * `cfgModelRoles.override`, whose string-valued type cannot carry the null tombstones.
	 */
	#commitRuntimeRoles(nonOwned: Record<string, string | null>): void {
		const next = { ...nonOwned, ...Object.fromEntries(this.#owned) };
		if (Object.keys(next).length === 0) this.#settings.clearOverrideValue(cfgModelRoles);
		else this.#settings.writeValue(cfgModelRoles, next, "override");
	}

	#writeRuntimeRoles(): void {
		this.#commitRuntimeRoles(this.#nonOwnedRuntimeRoles());
	}

	/** Stop owning `roles`, restoring each to its pre-loadout runtime value (or none). */
	#releaseRoles(roles: readonly string[]): void {
		const next = this.#nonOwnedRuntimeRoles();
		for (const role of roles) {
			this.#owned.delete(role);
			const base = this.#baseRoles.get(role);
			if (base !== undefined) next[role] = base;
		}
		this.#commitRuntimeRoles(next);
	}

	/** Own the roles the owned selectors newly resolve through (aliases, unassigned fallbacks). */
	#pinDependencies(): void {
		const active = this.#active;
		if (!active) return;
		const settings = this.#settings;
		const models: Record<string, string | null> = {};
		for (const role of loadoutRequiredRoles(cfgCouncilMembers.get(settings))) {
			models[role] = this.#owned.has(role) ? (this.#owned.get(role) ?? null) : (settings.getModelRole(role) ?? null);
		}
		const existing: Record<string, string | null> = {};
		for (const [role, value] of this.#owned) if (!Object.hasOwn(models, role)) existing[role] = value;
		const pins = computeDependencyPins({ ...active.current.values, models }, settings, existing);
		for (const [role, value] of Object.entries(pins)) if (!this.#owned.has(role)) this.#own(role, value);
	}

	/** Session-only roster write: every member role it adds is frozen at its current value. */
	#applyRoster(value: unknown): void {
		const settings = this.#settings;
		this.#bypassed(() => {
			settings.writeValue(cfgCouncilMembers, value, "override");
			for (const role of loadoutRequiredRoles(cfgCouncilMembers.get(settings))) {
				if (!this.#owned.has(role)) this.#own(role, settings.getModelRole(role) ?? null);
			}
			this.#pinDependencies();
			this.#writeRuntimeRoles();
		});
	}

	#createGuard(): SettingsWriteGuard {
		const settings = this.#settings;
		return {
			write: (setting, value, layer) => {
				if (!this.#active || this.#bypass) return false;
				if (setting === cfgModelRoles) {
					// Whole-map write: owned keys become session-only edits; other keys replace the
					// non-owned runtime roles (those absent from `value` drop, as whole-map semantics require).
					const nonOwned: Record<string, string | null> = {};
					if (isRecord(value)) {
						for (const [role, entry] of Object.entries(value)) {
							if (this.#owned.has(role)) this.#owned.set(role, roleValueOf(entry));
							else nonOwned[role] = roleValueOf(entry);
						}
					}
					this.#bypassed(() => {
						this.#pinDependencies();
						this.#commitRuntimeRoles(nonOwned);
					});
					if (layer === "global") this.#queueNotice("Model roles");
					return true;
				}
				const label = FROZEN_SETTINGS.get(setting);
				if (label === undefined) return false;
				if (setting === cfgCouncilMembers) {
					this.#applyRoster(value);
					if (layer === "global") this.#queueNotice(label);
					return true;
				}
				// A session-level write (cfg:// override) stays as-is and becomes a deviation.
				if (layer === "override") return false;
				this.#bypassed(() => settings.writeValue(setting, value, "override"));
				this.#queueNotice(label);
				return true;
			},
			unset: setting => {
				if (!this.#active || this.#bypass) return false;
				if (setting === cfgModelRoles) return true;
				const label = FROZEN_SETTINGS.get(setting);
				if (label === undefined) return false;
				if (setting === cfgCouncilMembers) this.#applyRoster(setting.default);
				else this.#bypassed(() => settings.writeValue(setting, setting.default, "override"));
				this.#queueNotice(label);
				return true;
			},
			// The loadout owns the runtime slot: a clear (e.g. cfg:// `/save`'s follow-up) keeps the session value.
			clearOverride: setting =>
				this.#active !== undefined && !this.#bypass && (setting === cfgModelRoles || FROZEN_SETTINGS.has(setting)),
			modelRole: (role, modelId) => {
				if (!this.#active || this.#bypass || !this.#owned.has(role)) return false;
				this.#bypassed(() => {
					this.#owned.set(role, modelId ?? null);
					this.#pinDependencies();
					this.#writeRuntimeRoles();
				});
				this.#queueNotice(loadoutRoleLabel(role, settings));
				return true;
			},
			modelRoleOverrides: roles => {
				if (!this.#active || this.#bypass) return false;
				this.#bypassed(() => {
					const nonOwned = this.#nonOwnedRuntimeRoles();
					for (const [role, modelId] of Object.entries(roles)) {
						if (!modelId) continue;
						if (this.#owned.has(role)) this.#owned.set(role, modelId);
						else nonOwned[role] = modelId;
					}
					this.#pinDependencies();
					this.#commitRuntimeRoles(nonOwned);
				});
				return true;
			},
			runtimeRoleUpdate: (role, modelId) => {
				if (!this.#active || this.#bypass) return false;
				if (this.#owned.has(role)) return true;
				if (settings.getModelRoleProvenance(role) !== "runtime") return false;
				// Upstream copies the runtime map through a string-only filter that would strip tombstones.
				this.#bypassed(() => {
					const nonOwned = this.#nonOwnedRuntimeRoles();
					if (modelId === undefined) delete nonOwned[role];
					else nonOwned[role] = modelId;
					this.#commitRuntimeRoles(nonOwned);
				});
				return true;
			},
		};
	}

	/** Coalesced listener on `modelRoles` and every frozen setting: record session-only deviations. */
	#onFrozenValueChanged(): void {
		const active = this.#active;
		if (!active || this.#bypass) return;
		const next = readEffectiveState(this.#settings, Object.keys(active.current.pins.roles));
		if (loadoutStateEqual(next, active.current)) return;
		for (const [role, value] of Object.entries({ ...next.pins.roles, ...next.values.models })) this.#own(role, value);
		this.#active = { name: active.name, base: active.base, current: next };
		this.recordCurrentState();
		this.#refreshStatus();
	}

	/** `/advisor` toggles only the session flag; while active, mirror it into the setting as a deviation. */
	#mirrorAdvisorFlag(): void {
		if (!this.#active || this.#bypass) return;
		const enabled = this.#session.isAdvisorEnabled();
		if (cfgAdvisorEnabled.get(this.#settings) !== enabled) cfgAdvisorEnabled.override(this.#settings, enabled);
	}

	// ─────────────────────────────────────────────────────────────────────────
	// UI
	// ─────────────────────────────────────────────────────────────────────────

	#notify(message: string, type: "info" | "warning" | "error"): void {
		if (this.#ui) this.#ui.notify(message, type);
		else logger.debug("Loadout notice without UI", { message, type });
	}

	/** Collect a session-only change label; one notice per microtask names every label. */
	#queueNotice(label: string): void {
		if (this.#notices.size === 0) {
			queueMicrotask(() => {
				const labels = [...this.#notices];
				this.#notices.clear();
				const name = this.#active?.name;
				if (name === undefined || labels.length === 0) return;
				this.#notify(`Loadout "${name}" is active: ${labels.join(", ")} changed for this session only.`, "info");
			});
		}
		this.#notices.add(label);
	}

	#refreshStatus(): void {
		const active = this.active;
		const label = active ? `${active.name}${active.modified ? "*" : ""}` : undefined;
		setStatusLineLoadoutTag(this.#session, label);
		this.#ui?.setStatus(LOADOUT_STATUS_KEY, label === undefined ? undefined : `loadout ${label}`);
	}
}
