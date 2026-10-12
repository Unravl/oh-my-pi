/**
 * `/loadout` command, `--loadout` flag, and the session-lifecycle rules that keep a tab's
 * loadout attached across start, resume, `/new`, branch and tree navigation.
 *
 * Bound by `main.ts` into the preloaded extension set (never forwarded to subagents), so only
 * the primary CLI session runs it.
 */
import type { AutocompleteItem } from "@oh-my-pi/pi-tui";
import { shortenPath } from "@oh-my-pi/pi-tui/render/render-utils";
import { logger } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";
import { loadExtensionFromFactory } from "../extensibility/extensions/loader";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionFactory,
	ExtensionUISelectOption,
	LoadExtensionsResult,
} from "../extensibility/extensions/types";
import { AgentRegistry } from "../registry/agent-registry";
import type { AgentSession } from "../session/agent-session";
import type { EventBus } from "../utils/event-bus";
import { runLoadoutEditor } from "./editor";
import { type LoadoutRuntime, loadoutRuntimeFor } from "./runtime";
import type { LoadoutStoreSnapshot } from "./store";
import { LOADOUT_ENTRY_TYPE } from "./types";
import { captureLoadoutValues, loadoutNameError, summarizeLoadout } from "./values";

/** Subcommands, with their completion descriptions. */
const LOADOUT_VERBS: Readonly<Record<string, string>> = {
	list: "List saved loadouts",
	new: "Create a loadout from this session's settings",
	edit: "Edit a saved loadout",
	delete: "Delete a saved loadout",
	save: "Save this session's loadout values",
	default: "Show or set the loadout new sessions start with",
	off: "Unload the active loadout",
};
const NEW_LOADOUT_OPTION = "New loadout…";

interface LoadoutBinding {
	session: AgentSession;
	runtime: LoadoutRuntime;
	/** The warm-up store read; failures are logged and resolve to undefined. */
	stored: Promise<LoadoutStoreSnapshot | undefined>;
}

/** The main session a context belongs to; undefined for subagents or an unregistered session. */
function resolveMainSession(ctx: ExtensionContext): AgentSession | undefined {
	if (ctx.agent.kind !== "main") return undefined;
	return AgentRegistry.global().get(ctx.agent.id)?.session ?? undefined;
}

function isTui(ctx: ExtensionContext): boolean {
	return ctx.mode === "tui" && ctx.hasUI;
}

function unknownLoadoutMessage(name: string, snapshot: LoadoutStoreSnapshot): string {
	const names = [...snapshot.loadouts.keys()];
	return `Unknown loadout "${name}". Loadouts: ${names.length > 0 ? names.join(", ") : "none"}`;
}

/** Commands that may switch the live model let a running turn finish first. */
async function waitUntilIdle(ctx: ExtensionCommandContext): Promise<void> {
	if (ctx.isIdle()) return;
	ctx.ui.notify("Loadout change will apply when the current turn finishes.", "info");
	await ctx.waitForIdle();
}

export function createLoadoutExtension(): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		/** Runtime of the last resolved session; completions are synchronous and read its name cache. */
		let lastRuntime: LoadoutRuntime | undefined;
		/** Set by tree navigation; the next turn start reconciles the journal with the tab state. */
		let journalCheckPending = false;
		/**
		 * True while `--loadout` activates in print/json mode. Those modes have no UI, so its error and
		 * warning notices also go to stderr, in main.ts' non-interactive extension-warning format.
		 */
		let echoToStderr = false;

		const attach = (ctx: ExtensionContext): LoadoutBinding | undefined => {
			const session = resolveMainSession(ctx);
			if (!session) return undefined;
			const runtime = loadoutRuntimeFor(session);
			runtime.setUi(
				{
					notify(message, type) {
						ctx.ui.notify(message, type);
						if (echoToStderr && (type === "error" || type === "warning")) {
							process.stderr.write(`${chalk.yellow(`${message}\n`)}`);
						}
					},
					setStatus(key, text) {
						// The TUI draws the tag in the status bar (setStatusLineLoadoutTag); other hosts (RPC) keep the hook status.
						if (!isTui(ctx)) ctx.ui.setStatus(key, text);
					},
				},
				data => pi.appendEntry(LOADOUT_ENTRY_TYPE, data),
			);
			lastRuntime = runtime;
			const stored = runtime.store.read().catch((error: unknown) => {
				logger.warn("Failed to read loadouts", {
					path: runtime.store.filePath,
					error: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			});
			return { session, runtime, stored };
		};

		pi.registerFlag("loadout", { type: "string", description: "Activate a loadout for this session" });

		pi.registerCommand("loadout", {
			description: "Switch, create, edit, or delete session loadouts",
			getArgumentCompletions(prefix: string): AutocompleteItem[] | null {
				const names = lastRuntime?.store.cachedNames() ?? [];
				if (!/\s/.test(prefix)) {
					const items: AutocompleteItem[] = [
						...Object.entries(LOADOUT_VERBS).map(([verb, description]) => ({
							value: verb,
							label: verb,
							description,
						})),
						...names.map(name => ({ value: name, label: name, description: "activate" })),
					].filter(item => item.value.startsWith(prefix));
					return items;
				}
				const match = /^(edit|delete|save|default)\s+(\S*)$/.exec(prefix);
				if (!match) return null;
				const [, verb, partial] = match;
				const candidates = verb === "default" ? [...names, "off"] : names;
				const items = candidates
					.filter(name => name.startsWith(partial))
					.map(name => ({ value: `${verb} ${name}`, label: name }));
				return items;
			},
			async handler(args, ctx) {
				const binding = attach(ctx);
				if (!binding) {
					ctx.ui.notify("Loadouts are only available in the main session.", "error");
					return;
				}
				const [verb = "", arg] = args.trim().split(/\s+/);
				try {
					await runCommand(binding, ctx, verb, arg);
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
			},
		});

		pi.on("session_start", async (_event, ctx) => {
			const binding = attach(ctx);
			if (!binding) return;
			const flag = pi.getFlag("loadout");
			const requested = typeof flag === "string" ? flag.trim() : "";
			if (requested !== "") {
				echoToStderr = ctx.mode === "print" || ctx.mode === "json";
				try {
					if (await binding.runtime.activate(requested, { switchLiveModel: true, announce: true })) return;
				} finally {
					echoToStderr = false;
				}
			}
			await binding.runtime.reattachForResume({ allowLiveSwitch: true });
		});

		pi.on("session_switch", async (event, ctx) => {
			const binding = attach(ctx);
			if (!binding) return;
			journalCheckPending = false;
			const { runtime } = binding;
			if (event.reason === "resume") {
				await runtime.prepareResumeSwitch();
				return;
			}
			if (runtime.active) {
				runtime.recordCurrentState();
				return;
			}
			const defaultName = (await binding.stored)?.defaultName;
			if (defaultName) await runtime.activate(defaultName, { switchLiveModel: true, announce: false });
		});

		pi.on("session_branch", (_event, ctx) => {
			const binding = attach(ctx);
			if (!binding) return;
			journalCheckPending = false;
			binding.runtime.syncJournal();
		});

		pi.on("session_tree", (_event, ctx) => {
			if (!attach(ctx)) return;
			journalCheckPending = true;
		});

		pi.on("agent_start", (_event, ctx) => {
			// Only a pending tree-navigation check needs the runtime; skip the per-turn store read otherwise.
			if (!journalCheckPending) return;
			const binding = attach(ctx);
			if (!binding) return;
			journalCheckPending = false;
			binding.runtime.syncJournal();
		});
	};
}

async function runCommand(
	binding: LoadoutBinding,
	ctx: ExtensionCommandContext,
	verb: string,
	arg: string | undefined,
): Promise<void> {
	const { runtime } = binding;
	switch (verb) {
		case "":
			await (isTui(ctx) ? showMenu(binding, ctx) : showStatus(binding, ctx));
			return;
		case "off":
			await unload(runtime, ctx);
			return;
		case "list":
			await listLoadouts(runtime, ctx);
			return;
		case "new":
			await createLoadout(binding, ctx, arg);
			return;
		case "edit":
			await editLoadout(binding, ctx, arg);
			return;
		case "delete":
			await deleteLoadout(runtime, ctx, arg);
			return;
		case "save":
			await saveLoadout(binding, ctx, arg);
			return;
		case "default":
			await setDefaultLoadout(runtime, ctx, arg);
			return;
	}
	if (loadoutNameError(verb) !== undefined) {
		ctx.ui.notify(`Unknown loadout or subcommand "${verb}".`, "error");
		return;
	}
	await waitUntilIdle(ctx);
	await runtime.activate(verb, { switchLiveModel: true, announce: true });
}

async function showMenu(binding: LoadoutBinding, ctx: ExtensionCommandContext): Promise<void> {
	const { runtime } = binding;
	const snapshot = await runtime.store.read();
	const active = runtime.active;
	const options: ExtensionUISelectOption[] = [];
	for (const [name, values] of snapshot.loadouts) {
		const details = [summarizeLoadout(values)];
		if (active?.name === name) details.push(active.modified ? "active*" : "active");
		if (snapshot.defaultName === name) details.push("default");
		options.push({ label: name, description: details.join(" · ") });
	}
	options.push({ label: NEW_LOADOUT_OPTION });
	const unloadOption = active ? `Unload "${active.name}"` : undefined;
	if (unloadOption) options.push({ label: unloadOption });

	const choice = await ctx.ui.select("Loadouts", options, {
		helpText: "enter activate · /loadout edit|delete|save|default <name>",
	});
	if (choice === undefined) return;
	if (choice === NEW_LOADOUT_OPTION) {
		await createLoadout(binding, ctx, undefined);
		return;
	}
	if (choice === unloadOption) {
		await unload(runtime, ctx);
		return;
	}
	await waitUntilIdle(ctx);
	await runtime.activate(choice, { switchLiveModel: true, announce: true });
}

async function showStatus(binding: LoadoutBinding, ctx: ExtensionCommandContext): Promise<void> {
	const { runtime } = binding;
	const snapshot = await runtime.store.read();
	const active = runtime.active;
	const names = [...snapshot.loadouts.keys()];
	const lines = [
		active
			? `Active loadout: ${active.name}${active.modified ? "*" : ""} · ${summarizeLoadout(active.current.values)}`
			: "No loadout is active.",
		`Loadouts: ${names.length > 0 ? names.join(", ") : "none"}`,
		`Default: ${snapshot.defaultName ?? "none"}`,
	];
	ctx.ui.notify(lines.join("\n"), "info");
}

async function unload(runtime: LoadoutRuntime, ctx: ExtensionCommandContext): Promise<void> {
	if (!runtime.active) {
		ctx.ui.notify("No loadout is active.", "info");
		return;
	}
	await waitUntilIdle(ctx);
	await runtime.deactivate({ record: true, switchLiveModel: true, announce: true });
}

async function listLoadouts(runtime: LoadoutRuntime, ctx: ExtensionCommandContext): Promise<void> {
	const snapshot = await runtime.store.read();
	const active = runtime.active;
	const activeMarker = active?.modified ? "active*" : "active";
	const lines = [`Loadouts (${shortenPath(runtime.store.filePath)}):`];
	for (const [name, values] of snapshot.loadouts) {
		const isActive = active?.name === name;
		const markers: string[] = [];
		if (isActive) markers.push(activeMarker);
		if (snapshot.defaultName === name) markers.push("default");
		const tag = markers.length > 0 ? ` (${markers.join(", ")})` : "";
		lines.push(`${isActive ? "* " : "  "}${name}${tag} — ${summarizeLoadout(values)}`);
	}
	for (const [name, reason] of snapshot.invalid) {
		lines.push(`${active?.name === name ? "* " : "  "}${name} — invalid: ${reason}`);
	}
	ctx.ui.notify(lines.join("\n"), "info");
}

async function createLoadout(
	binding: LoadoutBinding,
	ctx: ExtensionCommandContext,
	requestedName: string | undefined,
): Promise<void> {
	const { runtime, session } = binding;
	let name = requestedName;
	if (!name) {
		if (!isTui(ctx)) {
			ctx.ui.notify("Usage: /loadout new <name>", "error");
			return;
		}
		name = (await ctx.ui.input("New loadout name"))?.trim();
		if (!name) return;
	}
	const nameError = loadoutNameError(name);
	if (nameError) {
		ctx.ui.notify(nameError, "error");
		return;
	}
	const snapshot = await runtime.store.read();
	if (snapshot.loadouts.has(name) || snapshot.invalid.has(name)) {
		ctx.ui.notify(`Loadout "${name}" already exists; use /loadout edit ${name} or /loadout save ${name}.`, "error");
		return;
	}
	const draft = runtime.active?.current.values ?? captureLoadoutValues(session);
	if (typeof draft === "string") {
		ctx.ui.notify(draft, "error");
		return;
	}
	let values = draft;
	if (isTui(ctx)) {
		const edited = await runLoadoutEditor(ctx, session, {
			title: "New loadout",
			name,
			values: draft,
			allowRename: true,
		});
		if (!edited) return;
		name = edited.name;
		values = edited.values;
	}
	await runtime.store.save(name, values, { kind: "create" });
	ctx.ui.notify(`Saved loadout "${name}". Activate with /loadout ${name}.`, "info");
}

async function editLoadout(
	binding: LoadoutBinding,
	ctx: ExtensionCommandContext,
	name: string | undefined,
): Promise<void> {
	const { runtime, session } = binding;
	if (!isTui(ctx)) {
		ctx.ui.notify(`Editing needs the interactive TUI; edit ${runtime.store.filePath} directly.`, "error");
		return;
	}
	if (!name) {
		ctx.ui.notify("Usage: /loadout edit <name>", "error");
		return;
	}
	const nameError = loadoutNameError(name);
	if (nameError) {
		ctx.ui.notify(nameError, "error");
		return;
	}
	const snapshot = await runtime.store.read();
	const invalidReason = snapshot.invalid.get(name);
	if (invalidReason !== undefined) {
		ctx.ui.notify(`Loadout "${name}" is invalid: ${invalidReason}`, "error");
		return;
	}
	const values = snapshot.loadouts.get(name);
	if (!values) {
		ctx.ui.notify(unknownLoadoutMessage(name, snapshot), "error");
		return;
	}
	const edited = await runLoadoutEditor(ctx, session, { title: "Edit loadout", name, values, allowRename: true });
	if (!edited) return;
	// Other sessions keep their snapshots; only this tab re-applies the edited definition.
	const reapply = runtime.active?.name === name;
	if (reapply) await waitUntilIdle(ctx);
	await runtime.store.save(
		edited.name,
		edited.values,
		edited.name === name ? { kind: "overwrite" } : { kind: "rename", from: name },
	);
	ctx.ui.notify(`Saved loadout "${edited.name}".`, "info");
	if (reapply) await runtime.activate(edited.name, { switchLiveModel: true, announce: true });
}

async function deleteLoadout(
	runtime: LoadoutRuntime,
	ctx: ExtensionCommandContext,
	name: string | undefined,
): Promise<void> {
	if (!name) {
		ctx.ui.notify("Usage: /loadout delete <name>", "error");
		return;
	}
	const snapshot = await runtime.store.read();
	if (!snapshot.loadouts.has(name) && !snapshot.invalid.has(name)) {
		ctx.ui.notify(unknownLoadoutMessage(name, snapshot), "error");
		return;
	}
	if (
		isTui(ctx) &&
		!(await ctx.ui.confirm(`Delete loadout "${name}"?`, "Sessions already using it keep their frozen values."))
	) {
		return;
	}
	if (await runtime.store.remove(name)) {
		ctx.ui.notify(`Deleted loadout "${name}".`, "info");
	} else {
		ctx.ui.notify(`Loadout "${name}" no longer exists.`, "error");
	}
}

async function saveLoadout(
	binding: LoadoutBinding,
	ctx: ExtensionCommandContext,
	requestedName: string | undefined,
): Promise<void> {
	const { runtime, session } = binding;
	const active = runtime.active;
	const target = requestedName ?? active?.name;
	if (!target) {
		ctx.ui.notify("No active loadout; use /loadout save <name>.", "error");
		return;
	}
	const nameError = loadoutNameError(target);
	if (nameError) {
		ctx.ui.notify(nameError, "error");
		return;
	}
	const values = active?.current.values ?? captureLoadoutValues(session);
	if (typeof values === "string") {
		ctx.ui.notify(values, "error");
		return;
	}
	if (target !== active?.name && isTui(ctx)) {
		const snapshot = await runtime.store.read();
		if (
			(snapshot.loadouts.has(target) || snapshot.invalid.has(target)) &&
			!(await ctx.ui.confirm(
				`Overwrite loadout "${target}"?`,
				"Its saved values will be replaced with this session's.",
			))
		) {
			return;
		}
	}
	await runtime.store.save(target, values, { kind: "overwrite" });
	if (runtime.active?.name === target) runtime.rebaseline();
	ctx.ui.notify(`Saved loadout "${target}".`, "info");
}

async function setDefaultLoadout(
	runtime: LoadoutRuntime,
	ctx: ExtensionCommandContext,
	name: string | undefined,
): Promise<void> {
	if (!name) {
		const { defaultName } = await runtime.store.read();
		ctx.ui.notify(defaultName ? `Default loadout: ${defaultName}` : "No default loadout.", "info");
		return;
	}
	if (name === "off") {
		await runtime.store.setDefault(undefined);
		ctx.ui.notify("Default loadout cleared.", "info");
		return;
	}
	await runtime.store.setDefault(name);
	ctx.ui.notify(`Default loadout: ${name}. Sessions that start without a loadout use it.`, "info");
}

/** Bind `/loadout` into the preloaded extension set so `--loadout <name>` parses with the other extension flags. */
export async function bindLoadoutExtension(
	result: LoadExtensionsResult,
	cwd: string,
	eventBus: EventBus,
): Promise<void> {
	result.extensions.push(
		await loadExtensionFromFactory(createLoadoutExtension(), cwd, eventBus, result.runtime, "<inline-loadout>"),
	);
}
