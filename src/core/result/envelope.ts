import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { StackModelSchema } from "../stack/model.js";
import { OVERALL_STATUS_EXIT_CODES, REASON_REQUIRED_STATUSES } from "./status.js";
import {
  CheckExecutionSchema,
  FindingSchema,
  OverallStatusSchema,
  SeveritySchema,
  SummarySchema,
  isBlockingSeverity,
  type CheckExecution,
  type CheckStatus,
  type Finding,
  type Severity,
  type Summary,
} from "./types.js";

export const PROFILE_NAMES = ["quick", "ci", "release"] as const;

export const ProfileNameSchema = Type.Union([
  Type.Literal("quick"),
  Type.Literal("ci"),
  Type.Literal("release"),
]);
export type ProfileName = Static<typeof ProfileNameSchema>;

export const ConfigSourceSchema = Type.Union([
  Type.Literal("defaults"),
  Type.Literal("project"),
  Type.Literal("explicit"),
]);
export type ConfigSource = Static<typeof ConfigSourceSchema>;

export const ExitCodeSchema = Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2)]);
export type ExitCode = Static<typeof ExitCodeSchema>;

export const RunInfoSchema = Type.Object(
  {
    profile: ProfileNameSchema,
    /** Effective blocking threshold; absent in stage-1 envelopes. */
    failOn: Type.Optional(SeveritySchema),
    /** Absolute, normalized path. */
    root: Type.String({ minLength: 1 }),
    /** ISO 8601; volatile, excluded from determinism comparisons. */
    startedAt: Type.String({ minLength: 1 }),
    durationMs: Type.Number({ minimum: 0 }),
    config: Type.Object(
      {
        path: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
        source: ConfigSourceSchema,
        /** Stable hash of the effective policy for CI audit. */
        hash: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      },
      { additionalProperties: false },
    ),
    exitCode: ExitCodeSchema,
    status: OverallStatusSchema,
  },
  { additionalProperties: false },
);
export type RunInfo = Static<typeof RunInfoSchema>;

export const RESULT_SCHEMA_VERSION = "1.0" as const;

/**
 * The stable agent/CI interface (D-106). There is deliberately no random run id:
 * it would break determinism; the future MCP adapter keeps run handles in memory.
 */
export const ResultEnvelopeSchema = Type.Object(
  {
    schemaVersion: Type.Literal(RESULT_SCHEMA_VERSION),
    rvtVersion: Type.String({ minLength: 1 }),
    run: RunInfoSchema,
    stack: StackModelSchema,
    /** Registry order, then id; stable. */
    checks: Type.Array(CheckExecutionSchema),
    /** Flattened from checks, stable sort. */
    findings: Type.Array(FindingSchema),
    summary: SummarySchema,
  },
  { additionalProperties: false },
);
export type ResultEnvelope = Static<typeof ResultEnvelopeSchema>;

export const DEFAULT_FAIL_ON: Severity = "high";

/**
 * Derives the summary counts from the executed checks and findings. Reporters,
 * policy and the contract test all use this so the counts cannot drift.
 */
export function summarize(
  checks: readonly CheckExecution[],
  findings: readonly Finding[],
  failOn: Severity = DEFAULT_FAIL_ON,
): Summary {
  const byStatus: Record<CheckStatus, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    not_applicable: 0,
    unavailable: 0,
    error: 0,
  };
  for (const check of checks) {
    byStatus[check.status] += 1;
  }

  const bySeverity: Record<Severity, number> = {
    info: 0,
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
  };
  let blocking = 0;
  for (const finding of findings) {
    bySeverity[finding.severity] += 1;
    if (isBlockingSeverity(finding.severity, failOn)) {
      blocking += 1;
    }
  }

  return {
    checks: { total: checks.length, byStatus },
    findings: { total: findings.length, blocking, bySeverity },
  };
}

export interface ContractViolation {
  path: string;
  message: string;
}

export interface ValidateOptions {
  /** Overrides the envelope's recorded threshold; defaults to the run's `failOn`, then the policy default. */
  failOn?: Severity;
}

/**
 * Validates an envelope against the schema and the cross-field invariants that
 * JSON Schema cannot express (architecture-plan §2.2). Returns an empty array
 * when the envelope is valid.
 */
export function validateResultEnvelope(
  value: unknown,
  options: ValidateOptions = {},
): ContractViolation[] {
  const violations: ContractViolation[] = [];
  for (const error of Value.Errors(ResultEnvelopeSchema, value)) {
    violations.push({ path: error.path, message: error.message });
  }
  // Semantic invariants assume the shape is valid; field-level errors are enough otherwise.
  if (violations.length > 0) {
    return violations;
  }

  const envelope = value as ResultEnvelope;
  envelope.checks.forEach((check, index) => {
    const path = `/checks/${index}`;
    if (check.status === "passed" && check.findings.length > 0) {
      violations.push({ path, message: 'status "passed" must not carry findings' });
    }
    if (check.status === "failed" && check.findings.length === 0) {
      violations.push({ path, message: 'status "failed" requires at least one finding' });
    }
    if (
      REASON_REQUIRED_STATUSES.has(check.status) &&
      (check.reason === undefined || check.reason.trim() === "")
    ) {
      violations.push({
        path: `${path}/reason`,
        message: `a non-empty reason is required for status "${check.status}"`,
      });
    }
  });

  const failOn = options.failOn ?? envelope.run.failOn ?? DEFAULT_FAIL_ON;
  const expectedExitCode = OVERALL_STATUS_EXIT_CODES[envelope.run.status];
  if (envelope.run.exitCode !== expectedExitCode) {
    violations.push({
      path: "/run/exitCode",
      message: `status "${envelope.run.status}" maps to exit code ${expectedExitCode}, got ${envelope.run.exitCode}`,
    });
  }

  if (envelope.run.status === "passed") {
    if (envelope.findings.length > 0) {
      violations.push({
        path: "/run/status",
        message: '"passed" cannot carry findings',
      });
    }
    const notClean = envelope.checks.filter(
      (check) => check.status !== "passed" && check.status !== "not_applicable",
    );
    if (notClean.length > 0) {
      violations.push({
        path: "/run/status",
        message: `"passed" cannot summarize ${notClean.length} check(s) that are not passed or not applicable`,
      });
    }
  }

  if (
    envelope.run.status === "blocked" &&
    !envelope.findings.some((finding) => isBlockingSeverity(finding.severity, failOn))
  ) {
    violations.push({
      path: "/run/status",
      message: '"blocked" requires at least one finding at or above the blocking threshold',
    });
  }

  violations.push(
    ...summaryViolations(summarize(envelope.checks, envelope.findings, failOn), envelope.summary),
  );

  return violations;
}

function summaryViolations(expected: Summary, actual: Summary): ContractViolation[] {
  const violations: ContractViolation[] = [];
  const compare = (path: string, left: number, right: number): void => {
    if (left !== right) {
      violations.push({ path, message: `expected ${left}, got ${right}` });
    }
  };

  compare("/summary/checks/total", expected.checks.total, actual.checks.total);
  for (const status of Object.keys(expected.checks.byStatus) as CheckStatus[]) {
    compare(
      `/summary/checks/byStatus/${status}`,
      expected.checks.byStatus[status],
      actual.checks.byStatus[status],
    );
  }
  compare("/summary/findings/total", expected.findings.total, actual.findings.total);
  compare("/summary/findings/blocking", expected.findings.blocking, actual.findings.blocking);
  for (const severity of Object.keys(expected.findings.bySeverity) as Severity[]) {
    compare(
      `/summary/findings/bySeverity/${severity}`,
      expected.findings.bySeverity[severity],
      actual.findings.bySeverity[severity],
    );
  }
  return violations;
}
