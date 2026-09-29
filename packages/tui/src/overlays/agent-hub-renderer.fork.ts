/**
 * FORK(council): cost with the same magnitude-scaled precision as upstream
 * `formatCost` (sub-cent amounts keep four decimals so a real charge never reads
 * as free), capped at `maxFractionDigits` for surfaces whose columns only budget
 * two — the council tables render `$0.00` rather than `$0.0000`.
 */
export function formatCostCapped(cost: number, maxFractionDigits: number): string {
	const amount = typeof cost === "number" && Number.isFinite(cost) ? cost : 0;
	const scaled = amount < 0.01 ? 4 : amount < 1 ? 3 : 2;
	return `$${amount.toFixed(Math.min(scaled, Math.max(0, Math.trunc(maxFractionDigits))))}`;
}
