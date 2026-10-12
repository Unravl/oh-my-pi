/**
 * `/loadout new|edit` form editor (TUI only).
 *
 * A transaction over a cloned draft: nothing outside the draft (settings, runtime, session entries,
 * footer) is touched until the caller receives the result. The form takes the default editor slot
 * via `ctx.ui.custom`; every action that needs another dialog closes the form, runs that dialog as a
 * separate `ctx.ui.*` call, then re-opens the form — never nesting `ctx.ui.custom`.
 */
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import {
	type Component,
	extractPrintableText,
	Key,
	matchesKey,
	type TUI,
	truncateToWidth,
	visibleWidth,
} from "@oh-my-pi/pi-tui";
import { bottomBorder, row, topBorder } from "@oh-my-pi/pi-tui/chrome/overlay-box";
import { matchesSelectCancel, matchesSelectDown, matchesSelectUp } from "@oh-my-pi/pi-tui/keybinding-matchers";
import { buildSessionModelScope, ModelBrowser } from "@oh-my-pi/pi-tui/overlays/model-browser";
import { BROWSER_FRAME_ROWS } from "@oh-my-pi/pi-tui/overlays/model-picker";
import {
	formatModelSelectorValue,
	MAX_THINKING_SUFFIX_OPTIONS,
	parseModelString,
} from "@oh-my-pi/pi-tui/overlays/model-selector";
import type { Theme } from "@oh-my-pi/pi-tui/theme";
import {
	AUTO_THINKING,
	type ConfiguredThinkingLevel,
	getConfiguredThinkingLevelMetadata,
} from "@oh-my-pi/pi-tui/thinking";
import { resolveModelRoleValue } from "../config/model-resolver";
import { councilRoleLabel } from "../config/model-roles.fork";
import type { ExtensionCommandContext } from "../extensibility/extensions/types";
import { createModelBrowserSource } from "../modes/model-browser-source";
import type { AgentSession } from "../session/agent-session";
import { cfgCompactionThresholdTokens } from "../session/context-settings";
import { LOADOUT_ADVISOR_ROLE, LOADOUT_ROLE_ROWS, type LoadoutValues } from "./types";
import { formatRoleValue, formatTokenLimit, loadoutNameError, loadoutRoleLabel, parseLoadoutValues } from "./values";

type LoadoutFormAction =
	| { kind: "save" }
	| { kind: "cancel" }
	| { kind: "pickModel"; role: string }
	| { kind: "thinking"; role: string }
	| { kind: "rounds" }
	| { kind: "tokenLimit" }
	| { kind: "rename" };

type ToggleKey = "reviewers" | "adjudicator" | "advisor" | "subagentAdvisors";

type FormRow =
	| { kind: "header"; label: string }
	| { kind: "name"; label: string }
	| { kind: "model"; label: string; role: string }
	| { kind: "rounds"; label: string }
	| { kind: "toggle"; label: string; key: ToggleKey }
	| { kind: "tokenLimit"; label: string };

/** Editor state that outlives each form component (the form is re-opened after every dialog). */
interface LoadoutFormState {
	readonly title: string;
	readonly rows: readonly FormRow[];
	readonly draft: LoadoutValues;
	name: string;
	dirty: boolean;
	cursor: number;
	scroll: number;
}

const LABEL_WIDTH = 26;
const HELP_TEXT = "↑↓ move · enter edit · space toggle · t thinking · del unassign · s save · esc cancel";
const PICKER_OVERLAY_OPTIONS = { anchor: "bottom-center", width: "100%", maxHeight: "100%", margin: 0 } as const;

function buildRows(session: AgentSession, values: LoadoutValues, allowRename: boolean): FormRow[] {
	const settings = session.settings;
	const rows: FormRow[] = [];
	if (allowRename) rows.push({ kind: "name", label: "Name" });
	rows.push({ kind: "header", label: "Roles & Council" });
	for (const role of LOADOUT_ROLE_ROWS) rows.push({ kind: "model", label: loadoutRoleLabel(role, settings), role });
	for (const member of values.councilMembers) {
		let label = councilRoleLabel(member.role);
		if (!member.enabled) label += " (disabled)";
		if (member.round !== undefined) label += ` (round ${member.round})`;
		rows.push({ kind: "model", label, role: member.role });
	}
	rows.push({ kind: "model", label: loadoutRoleLabel("adjudicator", settings), role: "adjudicator" });
	rows.push({ kind: "rounds", label: "Review rounds" });
	rows.push({ kind: "toggle", label: "Reviewer advisors", key: "reviewers" });
	rows.push({ kind: "toggle", label: "Adjudicator advisor", key: "adjudicator" });
	rows.push({ kind: "header", label: "Advisor" });
	rows.push({ kind: "toggle", label: "Advisor", key: "advisor" });
	rows.push({ kind: "toggle", label: "Subagent advisors", key: "subagentAdvisors" });
	rows.push({ kind: "model", label: "Advisor model", role: LOADOUT_ADVISOR_ROLE });
	rows.push({ kind: "header", label: "Settings" });
	rows.push({ kind: "tokenLimit", label: "Compaction Token Limit" });
	return rows;
}

function toggleValue(draft: LoadoutValues, key: ToggleKey): boolean {
	switch (key) {
		case "reviewers":
			return draft.councilAdvisor.reviewers;
		case "adjudicator":
			return draft.councilAdvisor.adjudicator;
		case "advisor":
			return draft.advisor;
		case "subagentAdvisors":
			return draft.subagentAdvisors;
	}
}

function flipToggle(draft: LoadoutValues, key: ToggleKey): void {
	switch (key) {
		case "reviewers":
			draft.councilAdvisor.reviewers = !draft.councilAdvisor.reviewers;
			return;
		case "adjudicator":
			draft.councilAdvisor.adjudicator = !draft.councilAdvisor.adjudicator;
			return;
		case "advisor":
			draft.advisor = !draft.advisor;
			return;
		case "subagentAdvisors":
			draft.subagentAdvisors = !draft.subagentAdvisors;
			return;
	}
}

function rowValue(state: LoadoutFormState, formRow: FormRow): string {
	switch (formRow.kind) {
		case "header":
			return "";
		case "name":
			return state.name;
		case "model":
			return formatRoleValue(state.draft.models[formRow.role] ?? null);
		case "rounds":
			return String(state.draft.councilRounds);
		case "toggle":
			return toggleValue(state.draft, formRow.key) ? "on" : "off";
		case "tokenLimit":
			return formatTokenLimit(state.draft.compactionTokenLimit);
	}
}

/** The loadout form: a bordered, scrollable list of rows in the default editor slot. */
class LoadoutFormComponent implements Component {
	#tui: TUI;
	#theme: Theme;
	#state: LoadoutFormState;
	#done: (action: LoadoutFormAction) => void;
	#closed = false;
	#revision = 0;
	#renderMemo: { width: number; revision: number; rows: number; scroll: number; lines: readonly string[] } | undefined;

	constructor(tui: TUI, theme: Theme, state: LoadoutFormState, done: (action: LoadoutFormAction) => void) {
		this.#tui = tui;
		this.#theme = theme;
		this.#state = state;
		this.#done = done;
		if (state.rows[state.cursor]?.kind === "header") this.#move(1);
	}

	handleInput(data: string): void {
		if (this.#closed) return;
		const state = this.#state;
		const current = state.rows[state.cursor];
		if (matchesSelectCancel(data) || matchesKey(data, Key.escape)) {
			this.#finish({ kind: "cancel" });
			return;
		}
		if (matchesSelectUp(data) || matchesKey(data, Key.up)) {
			this.#move(-1);
			return;
		}
		if (matchesSelectDown(data) || matchesKey(data, Key.down)) {
			this.#move(1);
			return;
		}
		if (!current) return;
		if (matchesKey(data, Key.enter) || matchesKey(data, Key.return) || matchesKey(data, Key.space)) {
			switch (current.kind) {
				case "toggle":
					flipToggle(state.draft, current.key);
					this.#changed();
					return;
				case "model":
					this.#finish({ kind: "pickModel", role: current.role });
					return;
				case "rounds":
					this.#finish({ kind: "rounds" });
					return;
				case "tokenLimit":
					this.#finish({ kind: "tokenLimit" });
					return;
				case "name":
					this.#finish({ kind: "rename" });
					return;
				case "header":
					return;
			}
		}
		if (matchesKey(data, Key.backspace) || matchesKey(data, Key.delete)) {
			if (current.kind === "model" && current.role !== "default" && state.draft.models[current.role] !== null) {
				state.draft.models[current.role] = null;
				this.#changed();
			}
			return;
		}
		const printable = extractPrintableText(data);
		if (printable === "t" && current.kind === "model") {
			this.#finish({ kind: "thinking", role: current.role });
			return;
		}
		if (printable === "s") this.#finish({ kind: "save" });
	}

	render(width: number): readonly string[] {
		const rows = this.#tui.terminal.rows;
		const state = this.#state;
		const memo = this.#renderMemo;
		if (
			memo?.width === width &&
			memo.revision === this.#revision &&
			memo.rows === rows &&
			memo.scroll === state.scroll
		) {
			return memo.lines;
		}
		const theme = this.#theme;
		const inner = Math.max(1, width - 4);
		const line = (content: string) => row(truncateToWidth(content, inner), width);
		const lines: string[] = [topBorder(width, state.title)];
		const capacity = this.#capacity();
		const overflow = state.rows.length > capacity;
		const windowSize = overflow ? capacity - 2 : state.rows.length;
		const end = Math.min(state.rows.length, state.scroll + windowSize);
		if (overflow) {
			lines.push(line(state.scroll > 0 ? theme.fg("dim", `↑ ${state.scroll} more`) : ""));
		}
		for (let i = state.scroll; i < end; i++) {
			const formRow = state.rows[i]!;
			if (formRow.kind === "header") {
				lines.push(line(theme.bold(theme.fg("muted", formRow.label))));
				continue;
			}
			const label = truncateToWidth(formRow.label, LABEL_WIDTH - 1);
			const padded = label + " ".repeat(Math.max(0, LABEL_WIDTH - visibleWidth(label)));
			const value = rowValue(state, formRow);
			const content =
				i === state.cursor
					? `${theme.fg("accent", `▶ ${padded}`)}${theme.fg("accent", value)}`
					: `  ${theme.fg("text", padded)}${theme.fg("muted", value)}`;
			lines.push(line(content));
		}
		if (overflow) {
			const below = state.rows.length - end;
			lines.push(line(below > 0 ? theme.fg("dim", `↓ ${below} more`) : ""));
		}
		lines.push(line(""));
		lines.push(line(theme.fg("dim", HELP_TEXT)));
		lines.push(bottomBorder(width));
		this.#renderMemo = { width, revision: this.#revision, rows, scroll: state.scroll, lines };
		return lines;
	}

	invalidate(): void {
		this.#renderMemo = undefined;
	}

	#capacity(): number {
		return Math.max(5, this.#tui.terminal.rows - 8);
	}

	#finish(action: LoadoutFormAction): void {
		this.#closed = true;
		this.#done(action);
	}

	#changed(): void {
		this.#state.dirty = true;
		this.#revision++;
		this.#tui.requestRender();
	}

	/** Move the cursor `step` selectable rows, skipping headers, and keep it inside the viewport. */
	#move(step: 1 | -1): void {
		const state = this.#state;
		let next = state.cursor + step;
		while (next >= 0 && next < state.rows.length && state.rows[next]!.kind === "header") next += step;
		if (next < 0 || next >= state.rows.length) return;
		state.cursor = next;
		this.#scrollToCursor();
		this.#revision++;
		this.#tui.requestRender();
	}

	#scrollToCursor(): void {
		const state = this.#state;
		const capacity = this.#capacity();
		if (state.rows.length <= capacity) {
			state.scroll = 0;
			return;
		}
		const windowSize = capacity - 2;
		// Reveal the section header directly above the cursor when scrolling up onto it.
		const top = state.cursor > 0 && state.rows[state.cursor - 1]!.kind === "header" ? state.cursor - 1 : state.cursor;
		if (top < state.scroll) state.scroll = top;
		if (state.cursor >= state.scroll + windowSize) state.scroll = state.cursor - windowSize + 1;
		state.scroll = Math.max(0, Math.min(state.scroll, state.rows.length - windowSize));
	}
}

/**
 * Model browser for one loadout row: the alt+p picker's browser and session scope under assignment
 * chrome. `ModelPickerComponent` itself labels every pick a session-only switch and offers quick roles.
 */
class LoadoutModelPicker implements Component {
	#tui: TUI;
	#theme: Theme;
	#browser: ModelBrowser;
	#label: string;

	constructor(
		tui: TUI,
		theme: Theme,
		session: AgentSession,
		label: string,
		currentSelector: string | undefined,
		done: (model: Model | undefined) => void,
	) {
		this.#tui = tui;
		this.#theme = theme;
		this.#label = label;
		const source = createModelBrowserSource(session.settings);
		const scopedModels = session.scopedModels.map(entry => entry.model);
		this.#browser = new ModelBrowser(source, { markOverContext: false });
		const load = () => {
			const scope = buildSessionModelScope(source, session.modelRegistry, scopedModels);
			this.#browser.setRoles(scope.roles);
			this.#browser.setMruOrder(scope.mruOrder);
			this.#browser.setPerfStats(source.modelPerf);
			this.#browser.setItems(scope.items);
		};
		load();
		if (currentSelector) {
			this.#browser.setCurrentSelector(currentSelector);
			this.#browser.selectSelector(currentSelector);
		}
		this.#browser.onActivate = item => done(item.model);
		this.#browser.onCancel = () => done(undefined);
		// Like the alt+p picker: re-read the catalog only if it moved since startup.
		if (scopedModels.length === 0) {
			session.modelRegistry
				.refreshIfStale()
				.then(changed => {
					if (changed) load();
				})
				.catch(() => undefined)
				.finally(() => this.#tui.requestRender());
		}
	}

	handleInput(data: string): void {
		// Mouse tracking is off outside fullscreen overlays; drop stray SGR reports.
		if (data.startsWith("\x1b[<")) return;
		this.#browser.handleInput(data);
	}

	render(width: number): string[] {
		const rows = Math.max(16, this.#tui.terminal.rows);
		this.#browser.setMaxVisible(Math.max(5, Math.floor(rows * 0.4) - 4 - BROWSER_FRAME_ROWS));
		const theme = this.#theme;
		const inner = Math.max(1, width - 4);
		return [
			topBorder(width, `Loadout model — ${this.#label}`),
			row(
				truncateToWidth(theme.fg("muted", " Assigns this loadout row; saved only when you save the form"), inner),
				width,
			),
			...this.#browser.render(inner).map(line => row(line, width)),
			row(truncateToWidth(theme.fg("dim", "↑↓ models · enter assign · type to search · esc cancel"), inner), width),
			bottomBorder(width),
		];
	}

	invalidate(): void {
		this.#browser.invalidate();
	}
}

/** Thinking levels selectable for `model` (mirrors ModelHubComponent's private thinking options). */
function thinkingLevelsFor(model: Model): ConfiguredThinkingLevel[] {
	if (!model.reasoning) return [];
	return [ThinkingLevel.Inherit, ThinkingLevel.Off, AUTO_THINKING, ...getSupportedEfforts(model)];
}

/** Ask for a thinking level; undefined on cancel. */
async function selectThinkingLevel(
	ctx: ExtensionCommandContext,
	label: string,
	levels: readonly ConfiguredThinkingLevel[],
	current: ConfiguredThinkingLevel | undefined,
): Promise<ConfiguredThinkingLevel | undefined> {
	const options = levels.map(level => {
		const meta = getConfiguredThinkingLevelMetadata(level);
		return { label: meta.label, description: meta.description };
	});
	const initialIndex = Math.max(0, levels.indexOf(current ?? ThinkingLevel.Inherit));
	const picked = await ctx.ui.select(`Thinking level — ${label}`, options, { initialIndex });
	if (picked === undefined) return undefined;
	const index = options.findIndex(option => option.label === picked);
	return index >= 0 ? levels[index] : undefined;
}

async function handlePickModel(
	ctx: ExtensionCommandContext,
	session: AgentSession,
	state: LoadoutFormState,
	role: string,
	label: string,
): Promise<void> {
	const value = state.draft.models[role] ?? null;
	const parsed = value === null ? undefined : parseModelString(value, MAX_THINKING_SUFFIX_OPTIONS);
	const currentSelector = parsed ? `${parsed.provider}/${parsed.id}` : undefined;
	const model = await ctx.ui.custom<Model | undefined>(
		(tui, theme, _keybindings, done) => new LoadoutModelPicker(tui, theme, session, label, currentSelector, done),
		{ overlay: true, overlayOptions: PICKER_OVERLAY_OPTIONS },
	);
	if (!model) return;
	const levels = thinkingLevelsFor(model);
	let level: ConfiguredThinkingLevel | undefined;
	if (levels.length > 0) {
		const sameModel = parsed?.provider === model.provider && parsed.id === model.id;
		level = await selectThinkingLevel(ctx, label, levels, sameModel ? parsed?.thinkingLevel : undefined);
		if (level === undefined) return;
	}
	state.draft.models[role] = formatModelSelectorValue(`${model.provider}/${model.id}`, level);
	state.dirty = true;
}

async function handleThinking(
	ctx: ExtensionCommandContext,
	session: AgentSession,
	state: LoadoutFormState,
	role: string,
	label: string,
): Promise<void> {
	const value = state.draft.models[role] ?? null;
	const resolved =
		value === null
			? undefined
			: resolveModelRoleValue(value, session.getAvailableModels(), { settings: session.settings });
	const model = resolved?.model;
	if (!model) {
		ctx.ui.notify("Pick a model first.", "warning");
		return;
	}
	const levels = thinkingLevelsFor(model);
	if (levels.length === 0) {
		ctx.ui.notify(`${model.provider}/${model.id} has no thinking levels.`, "warning");
		return;
	}
	const level = await selectThinkingLevel(ctx, label, levels, resolved?.thinkingLevel);
	if (level === undefined) return;
	state.draft.models[role] = formatModelSelectorValue(`${model.provider}/${model.id}`, level);
	state.dirty = true;
}

async function handleRounds(ctx: ExtensionCommandContext, state: LoadoutFormState): Promise<void> {
	const picked = await ctx.ui.select("Review rounds", ["1", "2"], { initialIndex: state.draft.councilRounds - 1 });
	if (picked !== "1" && picked !== "2") return;
	const rounds = picked === "2" ? 2 : 1;
	if (rounds === state.draft.councilRounds) return;
	state.draft.councilRounds = rounds;
	state.dirty = true;
}

const CUSTOM_TOKEN_LIMIT_LABEL = "Custom…";

async function handleTokenLimit(ctx: ExtensionCommandContext, state: LoadoutFormState): Promise<void> {
	const uiOptions = cfgCompactionThresholdTokens.ui?.options;
	const options = uiOptions === undefined || typeof uiOptions === "string" ? [] : uiOptions;
	const currentValue = state.draft.compactionTokenLimit === -1 ? "default" : String(state.draft.compactionTokenLimit);
	const currentIndex = options.findIndex(option => option.value === currentValue);
	const picked = await ctx.ui.select(
		"Compaction Token Limit",
		[
			...options.map(option => ({ label: option.label, description: option.description })),
			{ label: CUSTOM_TOKEN_LIMIT_LABEL, description: "Enter a token count" },
		],
		{ initialIndex: currentIndex >= 0 ? currentIndex : options.length },
	);
	if (picked === undefined) return;
	let limit: number;
	if (picked === CUSTOM_TOKEN_LIMIT_LABEL) {
		const input = await ctx.ui.input("Compaction token limit", "e.g. 120000 or 120k");
		if (input === undefined) return;
		const match = /^(\d+)(k?)$/i.exec(input.trim());
		const parsed = match ? Number(match[1]) * (match[2] ? 1000 : 1) : Number.NaN;
		if (!Number.isSafeInteger(parsed) || parsed < 1) {
			ctx.ui.notify(`"${input.trim()}" is not a token count (e.g. 120000 or 120k).`, "warning");
			return;
		}
		limit = parsed;
	} else {
		const option = options.find(entry => entry.label === picked);
		if (!option) return;
		if (option.value === "default") {
			limit = -1;
		} else {
			const parsed = Number(option.value);
			if (!Number.isSafeInteger(parsed) || parsed < 1) return;
			limit = parsed;
		}
	}
	if (limit === state.draft.compactionTokenLimit) return;
	state.draft.compactionTokenLimit = limit;
	state.dirty = true;
}

async function handleRename(ctx: ExtensionCommandContext, state: LoadoutFormState): Promise<void> {
	const input = await ctx.ui.input(`Loadout name (current: ${state.name})`);
	const name = input?.trim();
	if (!name || name === state.name) return;
	const error = loadoutNameError(name);
	if (error) {
		ctx.ui.notify(error, "warning");
		return;
	}
	state.name = name;
	state.dirty = true;
}

/**
 * Edit a loadout draft in the TUI. Returns the validated values and (possibly renamed) name on save,
 * undefined on cancel. Touches nothing outside the draft.
 */
export async function runLoadoutEditor(
	ctx: ExtensionCommandContext,
	session: AgentSession,
	init: { title: string; name: string; values: LoadoutValues; allowRename: boolean },
): Promise<{ name: string; values: LoadoutValues } | undefined> {
	const draft = structuredClone(init.values);
	const state: LoadoutFormState = {
		title: init.title,
		rows: buildRows(session, draft, init.allowRename),
		draft,
		name: init.name,
		dirty: false,
		cursor: 0,
		scroll: 0,
	};
	const labelOf = (role: string) => {
		const formRow = state.rows.find(entry => entry.kind === "model" && entry.role === role);
		return formRow?.label ?? role;
	};
	while (true) {
		const action = await ctx.ui.custom<LoadoutFormAction>(
			(tui, theme, _keybindings, done) => new LoadoutFormComponent(tui, theme, state, done),
		);
		switch (action.kind) {
			case "pickModel":
				await handlePickModel(ctx, session, state, action.role, labelOf(action.role));
				break;
			case "thinking":
				await handleThinking(ctx, session, state, action.role, labelOf(action.role));
				break;
			case "rounds":
				await handleRounds(ctx, state);
				break;
			case "tokenLimit":
				await handleTokenLimit(ctx, state);
				break;
			case "rename":
				await handleRename(ctx, state);
				break;
			case "save": {
				const values = parseLoadoutValues(draft, { requireDefault: true });
				if (typeof values === "string") {
					ctx.ui.notify(
						values.startsWith("models.default ") ? "Assign a Default model before saving." : values,
						"warning",
					);
					break;
				}
				return { name: state.name, values };
			}
			case "cancel":
				if (
					state.dirty &&
					!(await ctx.ui.confirm("Discard changes?", "Your edits to this loadout will be lost."))
				) {
					break;
				}
				return undefined;
		}
	}
}
