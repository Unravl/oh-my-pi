/**
 * Local-fork extensions of the settings store (`./settings`). Kept out of the
 * upstream file so weekly upstream merges only touch the thin `FORK(...)` hooks.
 *
 * - council: raw-layer inspection and project-setting provenance/removal for the
 *   council roster (`council.members`) and model-hub diagnostics.
 * - image-describe: `images.describeForTextModels` → `images.describeMode` migration.
 */
import { isRecord } from "@oh-my-pi/pi-utils";
import { JSONC } from "bun";
import { invalidate as invalidateCapabilityFsCache } from "../capability/fs";
import { IMAGE_DESCRIBE_MODES } from "../utils/image-describe-mode";
import { lookup as lookupSetting } from "./registry";
import type { RawSettings } from "./settings";

export type RawSettingLayer = "effective" | "global" | "project";

export type RawSettingInspection =
	| { configured: false }
	| {
			configured: true;
			/** Raw leaf value, or the malformed parent that blocked traversal to the leaf. */
			value: unknown;
			/** The value came from a malformed parent before the requested leaf. */
			blockedByParent?: true;
	  };

/** Inspect the configured leaf at `segments`, or the malformed parent that blocks traversal to it. */
export function inspectByPath(obj: RawSettings, segments: readonly string[]): RawSettingInspection {
	let current: unknown = obj;
	for (const segment of segments) {
		if (current === null || typeof current !== "object" || Array.isArray(current)) {
			return { configured: true, value: current, blockedByParent: true };
		}
		if (!Object.hasOwn(current, segment)) {
			return { configured: false };
		}
		current = (current as Record<string, unknown>)[segment];
	}
	return { configured: true, value: current };
}

/** Inspect a dotted setting path (registered or not) in a raw layer without applying a default. */
export function inspectRawSetting(layer: RawSettings, path: string): RawSettingInspection {
	return inspectByPath(layer, lookupSetting(path)?.segments ?? path.split("."));
}

/**
 * Dotted setting path → the project config file that declared it, keyed by the
 * per-read `sourcePaths` array a project read commits as `#projectSourcePaths`,
 * so provenance is adopted exactly when its layer is. Later files overwrite
 * earlier ones so the recorded source matches merge precedence.
 */
const projectSettingSources = new WeakMap<readonly string[], Map<string, string>>();

function recordSettingSources(data: RawSettings, prefix: string, filePath: string, sink: Map<string, string>): void {
	for (const key of Object.keys(data)) {
		const dotted = prefix ? `${prefix}.${key}` : key;
		sink.set(dotted, filePath);
		const value = data[key];
		if (isRecord(value)) recordSettingSources(value, dotted, filePath, sink);
	}
}

/** Record every path `data` (one project settings item from `filePath`) declares against its read's `sourcePaths`. */
export function recordProjectSettingSources(sourcePaths: readonly string[], data: RawSettings, filePath: string): void {
	let sink = projectSettingSources.get(sourcePaths);
	if (!sink) {
		sink = new Map();
		projectSettingSources.set(sourcePaths, sink);
	}
	recordSettingSources(data, "", filePath, sink);
}

/** Project file that supplied `path` in the read that committed `sourcePaths`, when known. */
export function projectSettingSource(sourcePaths: readonly string[], path: string): string | undefined {
	return projectSettingSources.get(sourcePaths)?.get(path);
}

/** Drop the recorded provenance of `path` after it was removed from the project layer. */
export function forgetProjectSettingSource(sourcePaths: readonly string[], path: string): void {
	projectSettingSources.get(sourcePaths)?.delete(path);
}

export function isYamlSettingsFile(filePath: string): boolean {
	return /\.ya?ml$/i.test(filePath);
}

/**
 * Remove `segments` from a non-YAML project settings file (JSON/JSONC). YAML files go
 * through the store's locked YAML writer instead.
 */
export async function removeSettingFromNonYamlFile(
	filePath: string,
	segments: readonly string[],
	deleteByPath: (obj: RawSettings, segments: readonly string[]) => void,
): Promise<void> {
	if (!/\.json$/i.test(filePath)) {
		throw new Error(`Cannot edit ${filePath} automatically; remove ${segments.join(".")} from it by hand`);
	}
	const parsed: unknown = JSONC.parse(await Bun.file(filePath).text());
	if (!isRecord(parsed) || !inspectByPath(parsed, segments).configured) return;
	deleteByPath(parsed, segments);
	await Bun.write(filePath, `${JSON.stringify(parsed, null, 2)}\n`);
	invalidateCapabilityFsCache(filePath);
}

/**
 * images.describeForTextModels (boolean) -> images.describeMode (enum).
 * Explicit user choices are preserved: true -> "auto", false -> "off".
 * Configs with no legacy key get the new "auto" default. Handles nested
 * and quoted-dotted sources; the target is always the nested form.
 */
export function migrateImageDescribeMode(raw: RawSettings): void {
	const describeImagesObj = isRecord(raw.images) ? (raw.images as Record<string, unknown>) : undefined;
	const legacyDescribeForTextModels =
		typeof describeImagesObj?.describeForTextModels === "boolean"
			? describeImagesObj.describeForTextModels
			: typeof raw["images.describeForTextModels"] === "boolean"
				? (raw["images.describeForTextModels"] as boolean)
				: undefined;
	if (legacyDescribeForTextModels === undefined) return;
	if (!describeImagesObj) {
		raw.images = {};
	}
	const target = raw.images as Record<string, unknown>;
	const flatMode = raw["images.describeMode"];
	if (target.describeMode === undefined) {
		target.describeMode =
			typeof flatMode === "string" && (IMAGE_DESCRIBE_MODES as readonly string[]).includes(flatMode)
				? flatMode
				: legacyDescribeForTextModels
					? "auto"
					: "off";
	}
	delete target.describeForTextModels;
	delete raw["images.describeForTextModels"];
	delete raw["images.describeMode"];
}
