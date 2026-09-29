/**
 * FORK(council): format a millisecond duration as a clock: `mm:ss` below one
 * hour, `h:mm:ss` at or above it. Live HUDs need second resolution; upstream
 * `formatDuration` is deliberately coarse and stays that way.
 */
export function formatElapsedClock(ms: number): string {
	const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
	const seconds = total % 60;
	const minutes = Math.floor(total / 60) % 60;
	const hours = Math.floor(total / 3600);
	const pad = (value: number) => String(value).padStart(2, "0");
	return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}
