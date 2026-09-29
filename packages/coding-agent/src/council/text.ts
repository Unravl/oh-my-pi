/**
 * Character ceiling for a council failure reason, wherever one is stored or quoted: artifact paths,
 * durable failure fields, lifecycle cards, adjudication context lines. Exported so a caller that
 * pre-clips before handing text over clips to the same bound the sanitizer would apply.
 */
export const COUNCIL_MEMBER_FAILURE_SANITIZE_LIMIT = 4_000;

/**
 * Single sanitizer for provider-supplied failure text that reaches a durable surface or Main's
 * context: control sequences are replaced with spaces, runs of whitespace collapse to one, and the
 * result is clamped. Durable manifests, lifecycle cards, adjudication reports, and published
 * summaries all quote raw provider errors, so they must not disagree about how a reason is cleaned
 * or clipped — one definition here, consumed everywhere a failure string is written down.
 */
export function sanitizeCouncilFailureText(
	text: string,
	limit: number = COUNCIL_MEMBER_FAILURE_SANITIZE_LIMIT,
): string {
	return text
		.slice(0, limit)
		.replace(/[\u0000-\u001f\u007f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}
