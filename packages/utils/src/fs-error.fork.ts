/** FORK(council): local-only fs-error helpers (imported as `@oh-my-pi/pi-utils/fs-error.fork`). */
import { type FsError, isFsError } from "./fs-error";

/** `hasFsCode` for a set of acceptable codes, for syscalls whose failure mode varies by platform or filesystem. */
export function hasAnyFsCode(err: unknown, ...codes: string[]): err is FsError {
	return isFsError(err) && codes.includes(err.code);
}
