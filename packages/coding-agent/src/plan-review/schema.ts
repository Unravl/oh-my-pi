/**
 * Plan Reviewer report contract: the JSON schema the reviewer subagent yields against, the
 * host-normalized report shape (ids `F1..Fn`, severity-sorted, trimmed), and the strict loader
 * for the persisted copy.
 */
import {
	buildOutputValidator,
	type BuildOutputValidatorResult,
	summarizeValidationFailure,
} from "../tools/output-schema-validator";

export type PlanReviewVerdict = "ready" | "revise" | "rethink";
export type PlanReviewSeverity = "critical" | "high" | "medium" | "low";
export type PlanReviewCategory = "correctness" | "completeness" | "risk" | "design" | "verification" | "scope";

export interface PlanReviewEvidence {
	path: string;
	symbol?: string;
	observation: string;
}

export interface PlanReviewFinding {
	/** Host-assigned `F1..Fn`, in severity order. */
	id: string;
	severity: PlanReviewSeverity;
	category: PlanReviewCategory;
	title: string;
	problem: string;
	evidence: PlanReviewEvidence[];
	recommendation: string;
}

export interface PlanReviewReport {
	verdict: PlanReviewVerdict;
	summary: string;
	findings: PlanReviewFinding[];
	strengths: string[];
}

type IncomingPlanReviewReport = Omit<PlanReviewReport, "findings"> & { findings: Omit<PlanReviewFinding, "id">[] };

/** Severity order, most severe first; also the finding sort key. */
export const PLAN_REVIEW_SEVERITIES: readonly PlanReviewSeverity[] = ["critical", "high", "medium", "low"];

const EVIDENCE_SCHEMA = {
	type: "object",
	properties: {
		path: { type: "string", minLength: 1, maxLength: 500 },
		symbol: { type: "string", maxLength: 300 },
		observation: { type: "string", minLength: 1, maxLength: 2000 },
	},
	required: ["path", "observation"],
	additionalProperties: false,
} as const;

const FINDING_SCHEMA = {
	type: "object",
	properties: {
		severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
		category: {
			type: "string",
			enum: ["correctness", "completeness", "risk", "design", "verification", "scope"],
		},
		title: { type: "string", minLength: 1, maxLength: 200 },
		problem: { type: "string", minLength: 1, maxLength: 3000 },
		evidence: { type: "array", minItems: 1, maxItems: 8, items: EVIDENCE_SCHEMA },
		recommendation: { type: "string", minLength: 1, maxLength: 3000 },
	},
	required: ["severity", "category", "title", "problem", "evidence", "recommendation"],
	additionalProperties: false,
} as const;

export const PLAN_REVIEW_REPORT_SCHEMA = {
	type: "object",
	properties: {
		verdict: { type: "string", enum: ["ready", "revise", "rethink"] },
		summary: { type: "string", minLength: 1, maxLength: 2000 },
		findings: { type: "array", maxItems: 20, items: FINDING_SCHEMA },
		strengths: { type: "array", maxItems: 5, items: { type: "string", minLength: 1, maxLength: 500 } },
	},
	required: ["verdict", "summary", "findings", "strengths"],
	additionalProperties: false,
} as const;

/** The persisted/normalized shape: the incoming schema plus the host-assigned finding id. */
const PERSISTED_PLAN_REVIEW_REPORT_SCHEMA = {
	...PLAN_REVIEW_REPORT_SCHEMA,
	properties: {
		...PLAN_REVIEW_REPORT_SCHEMA.properties,
		findings: {
			type: "array",
			maxItems: 20,
			items: {
				...FINDING_SCHEMA,
				properties: { ...FINDING_SCHEMA.properties, id: { type: "string", pattern: "^F[1-9][0-9]*$" } },
				required: ["id", ...FINDING_SCHEMA.required],
			},
		},
	},
} as const;

export class PlanReviewSchemaError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PlanReviewSchemaError";
	}
}

/** Validators per module-level schema constant, built once. */
const schemaValidators = new WeakMap<object, BuildOutputValidatorResult>();

function validateSchema<T>(schema: object, candidate: unknown, label: string): T {
	let built = schemaValidators.get(schema);
	if (built === undefined) {
		built = buildOutputValidator(schema);
		schemaValidators.set(schema, built);
	}
	const { validator, error } = built;
	if (error || !validator) {
		throw new PlanReviewSchemaError(`${label} schema is unusable: ${error ?? "no validator"}`);
	}
	const result = validator.validate(candidate);
	if (!result.success) {
		const failure = summarizeValidationFailure(result, candidate, validator.requiredFields);
		throw new PlanReviewSchemaError(`${label} is invalid: ${failure.message}`);
	}
	return candidate as T;
}

function requireText(value: string, field: string): string {
	const trimmed = value.trim();
	if (!trimmed) throw new PlanReviewSchemaError(`Plan review report is invalid: ${field} is blank`);
	return trimmed;
}

/**
 * Validate a reviewer's structured output and normalize it: every string trimmed (blank required
 * text rejected, blank optional text dropped), findings stable-sorted most severe first, then
 * numbered `F1..Fn` in that order. Throws {@link PlanReviewSchemaError}.
 */
export function normalizePlanReviewReport(data: unknown): PlanReviewReport {
	const report = validateSchema<IncomingPlanReviewReport>(PLAN_REVIEW_REPORT_SCHEMA, data, "Plan review report");
	const findings = report.findings
		.map((finding, index) => ({
			severity: finding.severity,
			category: finding.category,
			title: requireText(finding.title, `findings[${index}].title`),
			problem: requireText(finding.problem, `findings[${index}].problem`),
			evidence: finding.evidence.map((evidence, evidenceIndex) => {
				const symbol = evidence.symbol?.trim();
				return {
					path: requireText(evidence.path, `findings[${index}].evidence[${evidenceIndex}].path`),
					...(symbol ? { symbol } : {}),
					observation: requireText(
						evidence.observation,
						`findings[${index}].evidence[${evidenceIndex}].observation`,
					),
				};
			}),
			recommendation: requireText(finding.recommendation, `findings[${index}].recommendation`),
		}))
		.sort((a, b) => PLAN_REVIEW_SEVERITIES.indexOf(a.severity) - PLAN_REVIEW_SEVERITIES.indexOf(b.severity))
		.map((finding, index) => ({ id: `F${index + 1}`, ...finding }));
	return {
		verdict: report.verdict,
		summary: requireText(report.summary, "summary"),
		findings,
		strengths: report.strengths.map(strength => strength.trim()).filter(strength => strength.length > 0),
	};
}

/** Strictly load a persisted (already normalized) report; undefined when it does not match. */
export function parsePersistedPlanReviewReport(data: unknown): PlanReviewReport | undefined {
	try {
		return validateSchema<PlanReviewReport>(
			PERSISTED_PLAN_REVIEW_REPORT_SCHEMA,
			data,
			"Persisted plan review report",
		);
	} catch {
		return undefined;
	}
}
