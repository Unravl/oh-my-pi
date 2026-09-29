/**
 * Local-fork IRC peer roster for `./history-protocol`: `history://?status=parked&limit=32` lists a
 * bounded, caller-root-scoped peer roster; bare `history://` stays the full upstream index.
 */
import { LIST_STATUS_ORDER } from "@oh-my-pi/pi-tui/tools/irc";
import { IrcBus } from "../irc/bus";
import { type AgentRef, AgentRegistry } from "../registry/agent-registry";
import { ensurePersistedRoster, isCurrentSessionRosterRef } from "../registry/persisted-agents";
import type { InternalResource, InternalUrl, ResolveContext } from "./types";

export async function resolvePeerRoster(
	url: InternalUrl,
	context: ResolveContext | undefined,
	formatAgo: (timestamp: number) => string,
): Promise<InternalResource> {
	const registry = context?.agentRegistry ?? AgentRegistry.global();
	const rootSessionFile = await ensurePersistedRoster(registry, context?.sessionFile);
	const visible = registry.list().filter(ref => ref.kind !== "advisor");
	const content = renderPeers(
		url,
		visible,
		rootSessionFile,
		context?.session?.getAgentId?.() ?? undefined,
		registry === AgentRegistry.global(),
		formatAgo,
	);
	return {
		url: url.href,
		content,
		contentType: "text/markdown",
		size: Buffer.byteLength(content, "utf-8"),
	};
}

function renderPeers(
	url: InternalUrl,
	refs: AgentRef[],
	rootSessionFile: string | undefined,
	selfId: string | undefined,
	globalRegistry: boolean,
	formatAgo: (timestamp: number) => string,
): string {
	for (const key of url.searchParams.keys()) {
		if (key !== "status" && key !== "limit") throw new Error(`Unknown history:// roster option: ${key}`);
	}
	const status = url.searchParams.get("status");
	if (status !== null && status !== "running" && status !== "idle" && status !== "parked")
		throw new Error('history:// status must be "running", "idle", or "parked".');
	const limitRaw = url.searchParams.get("limit");
	const requestedLimit = limitRaw === null ? 32 : Number(limitRaw);
	if (!Number.isInteger(requestedLimit) || requestedLimit <= 0)
		throw new Error("history:// limit must be a positive integer.");
	const limit = Math.min(requestedLimit, 100);
	const counts = { running: 0, idle: 0, parked: 0 };
	const selected: AgentRef[] = [];
	for (const ref of refs) {
		if (ref.id === selfId || ref.status === "aborted" || !isCurrentSessionRosterRef(ref, rootSessionFile)) continue;
		if (ref.status === "running" || ref.status === "idle" || ref.status === "parked") {
			counts[ref.status]++;
			if (status ? ref.status === status : ref.status !== "parked") selected.push(ref);
		}
	}
	selected.sort(
		(a, b) =>
			(LIST_STATUS_ORDER[a.status] ?? 9) - (LIST_STATUS_ORDER[b.status] ?? 9) || b.lastActivity - a.lastActivity,
	);
	const shown = selected.slice(0, limit);
	const lines = [
		`# Peers — running ${counts.running}, idle ${counts.idle}, parked ${counts.parked}; shown ${shown.length}, truncated ${selected.length - shown.length}`,
		"",
	];
	for (const ref of shown) {
		const unread = globalRegistry ? IrcBus.global().unreadCount(ref.id) : 0;
		lines.push(
			`- ${ref.id} [${ref.displayName} · ${ref.kind} · ${ref.status}] — ` +
				[
					ref.activity || undefined,
					unread > 0 ? `unread ${unread}` : undefined,
					ref.parentId ? `parent ${ref.parentId}` : undefined,
					`active ${formatAgo(ref.lastActivity)}`,
				]
					.filter(Boolean)
					.join(", "),
		);
	}
	if (counts.parked) {
		lines.push("", "Parked identities: `read history://?status=parked`; `write agent://<id>` revives one.");
	}
	return `${lines.join("\n")}\n`;
}
