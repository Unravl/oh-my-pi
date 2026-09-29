/**
 * Local-fork strict workspace scans for `./workspace-tree`: council instruction discovery needs a
 * complete tree, so `strict` rejects scan errors, native truncation, and AGENTS.md cap exhaustion
 * instead of returning a partial tree.
 */
import { AGENTS_MD_LIMIT } from "./workspace-tree";

declare module "./workspace-tree" {
	interface BuildWorkspaceTreeOptions {
		/** Reject scan errors, native truncation, and ambiguous AGENTS.md cap exhaustion instead of returning a partial tree. */
		strict?: boolean;
	}
}

/** Throw when a strict scan came back truncated or hit the AGENTS.md cap (which may hide files). */
export function assertCompleteWorkspaceScan(
	rootPath: string,
	result: { truncated: boolean; agentsMdFiles: readonly unknown[] },
): void {
	if (result.truncated) {
		throw new Error(`Workspace scan for ${JSON.stringify(rootPath)} was truncated`);
	}
	if (result.agentsMdFiles.length >= AGENTS_MD_LIMIT) {
		throw new Error(
			`Workspace scan for ${JSON.stringify(rootPath)} reached the ${AGENTS_MD_LIMIT}-file AGENTS.md cap`,
		);
	}
}
