import * as fs from "node:fs";
import * as path from "node:path";
import { isEnoent, isRecord } from "@oh-my-pi/pi-utils";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { stringifyYamlConfig } from "@oh-my-pi/pi-utils/yaml-config";
import { YAML } from "bun";
import type { Settings } from "../config/settings";
import { LOADOUT_FILE_NAME, type LoadoutValues } from "./types";
import { loadoutNameError, parseLoadoutValues } from "./values";

export interface LoadoutStoreSnapshot {
	defaultName: string | undefined;
	/** Valid entries, in file order. */
	loadouts: ReadonlyMap<string, LoadoutValues>;
	/** Invalid entries: name → reason. */
	invalid: ReadonlyMap<string, string>;
}

export type LoadoutSaveMode = { kind: "create" } | { kind: "overwrite" } | { kind: "rename"; from: string };

export class LoadoutConflictError extends Error {}

type RawFile = Record<string, unknown> & { loadouts?: Record<string, unknown> };

const stores = new Map<string, LoadoutStore>();

/** Global loadout definitions in `<agentDir>/loadouts.yml`. */
export class LoadoutStore {
	readonly filePath: string;
	#names: readonly string[] = [];

	constructor(filePath: string) {
		this.filePath = filePath;
	}

	static forSettings(settings: Settings): LoadoutStore {
		const filePath = path.resolve(settings.getAgentDir(), LOADOUT_FILE_NAME);
		let store = stores.get(filePath);
		if (!store) {
			store = new LoadoutStore(filePath);
			stores.set(filePath, store);
		}
		return store;
	}

	async read(): Promise<LoadoutStoreSnapshot> {
		return this.#snapshot(await this.#readRaw());
	}

	cachedNames(): readonly string[] {
		return this.#names;
	}

	/** Synchronous re-read of the valid names, for callers that cannot await (the `~` input listener). */
	readNamesSync(): readonly string[] {
		let text: string;
		try {
			text = fs.readFileSync(this.filePath, "utf8");
		} catch (error) {
			if (!isEnoent(error)) throw error;
			text = "";
		}
		this.#snapshot(this.#parseRaw(text));
		return this.#names;
	}

	async save(name: string, values: LoadoutValues, mode: LoadoutSaveMode): Promise<void> {
		await this.#mutate(raw => {
			const nameError = loadoutNameError(name);
			if (nameError) throw new Error(nameError);
			const parsed = parseLoadoutValues(values, { requireDefault: true });
			if (typeof parsed === "string") {
				throw new Error(parsed.startsWith("models.default ") ? "Assign a Default model before saving." : parsed);
			}
			const loadouts = raw.loadouts ?? {};
			if (mode.kind === "create" && Object.hasOwn(loadouts, name)) {
				throw new LoadoutConflictError(`Loadout "${name}" already exists.`);
			}
			if (mode.kind === "rename") {
				if (!Object.hasOwn(loadouts, mode.from))
					throw new LoadoutConflictError(`Loadout "${mode.from}" no longer exists.`);
				if (name !== mode.from) {
					if (Object.hasOwn(loadouts, name)) throw new LoadoutConflictError(`Loadout "${name}" already exists.`);
					delete loadouts[mode.from];
					if (raw.default === mode.from) raw.default = name;
				}
			}
			loadouts[name] = {
				models: parsed.models,
				councilMembers: parsed.councilMembers,
				councilRounds: parsed.councilRounds,
				councilAdvisor: parsed.councilAdvisor,
				advisor: parsed.advisor,
				subagentAdvisors: parsed.subagentAdvisors,
				compactionTokenLimit: parsed.compactionTokenLimit,
			};
			raw.loadouts = loadouts;
			return true;
		});
	}

	async remove(name: string): Promise<boolean> {
		return this.#mutate(raw => {
			if (!raw.loadouts || !Object.hasOwn(raw.loadouts, name)) return false;
			delete raw.loadouts[name];
			if (raw.default === name) delete raw.default;
			return true;
		});
	}

	async setDefault(name: string | undefined): Promise<void> {
		await this.#mutate(raw => {
			if (name === undefined) {
				if (!Object.hasOwn(raw, "default")) return false;
				delete raw.default;
				return true;
			}
			if (!this.#snapshot(raw).loadouts.has(name)) throw new Error(`Unknown loadout "${name}".`);
			raw.default = name;
			return true;
		});
	}

	/** Locked read-modify-write; `fn` returns whether the file changed. */
	async #mutate(fn: (raw: RawFile) => boolean): Promise<boolean> {
		return withFileLock(this.filePath, async () => {
			const raw = await this.#readRaw();
			const changed = fn(raw);
			if (changed) {
				const tmpPath = `${this.filePath}.tmp`;
				await Bun.write(tmpPath, stringifyYamlConfig(raw));
				await fs.promises.rename(tmpPath, this.filePath);
			}
			this.#snapshot(raw);
			return changed;
		});
	}

	async #readRaw(): Promise<RawFile> {
		let text: string;
		try {
			text = await Bun.file(this.filePath).text();
		} catch (error) {
			if (isEnoent(error)) return {};
			throw error;
		}
		return this.#parseRaw(text);
	}

	#parseRaw(text: string): RawFile {
		let parsed: unknown;
		try {
			parsed = YAML.parse(text);
		} catch (error) {
			throw new Error(`${this.filePath}: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (parsed === null || parsed === undefined) return {};
		if (!isRecord(parsed)) throw new Error(`${this.filePath}: the file must be a mapping`);
		if (parsed.loadouts !== undefined && parsed.loadouts !== null && !isRecord(parsed.loadouts)) {
			throw new Error(`${this.filePath}: "loadouts" must be a mapping`);
		}
		if (parsed.loadouts === null) delete parsed.loadouts;
		return parsed as RawFile;
	}

	/** Build a snapshot from the raw file and refresh the name cache. */
	#snapshot(raw: RawFile): LoadoutStoreSnapshot {
		const loadouts = new Map<string, LoadoutValues>();
		const invalid = new Map<string, string>();
		for (const [name, entry] of Object.entries(raw.loadouts ?? {})) {
			const nameError = loadoutNameError(name);
			const values = nameError ?? parseLoadoutValues(entry, { requireDefault: true });
			if (typeof values === "string") invalid.set(name, values);
			else loadouts.set(name, values);
		}
		const defaultName = typeof raw.default === "string" && loadouts.has(raw.default) ? raw.default : undefined;
		this.#names = [...loadouts.keys()];
		return { defaultName, loadouts, invalid };
	}
}
