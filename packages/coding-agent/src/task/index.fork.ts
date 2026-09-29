/**
 * Fork-local spawn limiting shared between the `task` tool and Council runs.
 *
 * FORK(council): upstream keeps one spawn semaphore per `TaskTool` instance.
 * Council/convene children run outside the task tool, so the limiter is keyed
 * by the session's `ToolSession` instead and `TaskTool#getSpawnSemaphore`
 * adopts it. Every spawn in a session, from either path, then counts against
 * the same live `task.maxConcurrency`.
 */
import type { ToolSession } from "..";
import { Semaphore } from "./parallel";
import { cfgTaskMaxConcurrency } from "./settings";
import "./types.fork";

const sessionSpawnSemaphores = new WeakMap<ToolSession, Semaphore>();

/** Return the session-owned spawn limiter, creating it lazily and applying the live setting. */
export function getSessionSpawnSemaphore(session: ToolSession): Semaphore {
	const max = cfgTaskMaxConcurrency.get(session.settings);
	let semaphore = sessionSpawnSemaphores.get(session);
	if (semaphore) {
		semaphore.resize(max);
	} else {
		semaphore = new Semaphore(max);
		sessionSpawnSemaphores.set(session, semaphore);
	}
	return semaphore;
}

/**
 * Run work under the session's shared spawn limit. The live setting is applied
 * both before waiting and immediately before releasing so queued work observes
 * runtime limit changes without replacing the semaphore that counts holders.
 */
export async function withSessionSpawnPermit<T>(
	session: ToolSession,
	signal: AbortSignal | undefined,
	fn: () => T | Promise<T>,
): Promise<T> {
	const semaphore = getSessionSpawnSemaphore(session);
	await semaphore.acquire(signal);
	try {
		return await fn();
	} finally {
		getSessionSpawnSemaphore(session).release();
	}
}
