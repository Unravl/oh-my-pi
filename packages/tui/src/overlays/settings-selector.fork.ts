/**
 * FORK(council): coerce a submitted setting by its schema type rather than by
 * the type of its current value, so settings with no value yet (council knobs)
 * still store a number/boolean; non-numeric input for a number setting is
 * rejected instead of storing `NaN`.
 */
export function coerceSettingBySchema(path: string, value: string, schemaType: "number" | "boolean"): number | boolean {
	if (schemaType === "boolean") return value === "true";
	const numberValue = Number(value);
	if (!Number.isFinite(numberValue)) {
		throw new Error(`Invalid numeric value for ${path}`);
	}
	return numberValue;
}
