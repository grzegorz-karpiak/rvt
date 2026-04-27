import { type Static, Type } from "@sinclair/typebox";

/** Severity ladder, lowest first. Policy compares positions in this order. */
export const SEVERITY_ORDER = ["info", "low", "medium", "high", "critical"] as const;

export const SeveritySchema = Type.Union([
  Type.Literal("info"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("critical"),
]);
export type Severity = Static<typeof SeveritySchema>;

export function severityRank(severity: Severity): number {
  return SEVERITY_ORDER.indexOf(severity);
}

/** A finding blocks the run when its severity is at or above the `failOn` threshold. */
export function isBlockingSeverity(severity: Severity, failOn: Severity): boolean {
  return severityRank(severity) >= severityRank(failOn);
}

/** Shared by check executions (`kind`) and finding sources (`source.type`). */
export const OriginSchema = Type.Union([
  Type.Literal("builtin"),
  Type.Literal("tool"),
  Type.Literal("custom"),
]);
export type Origin = Static<typeof OriginSchema>;

export const CheckStatusSchema = Type.Union([
  Type.Literal("passed"),
  Type.Literal("failed"),
  Type.Literal("skipped"),
  Type.Literal("not_applicable"),
  Type.Literal("unavailable"),
  Type.Literal("error"),
]);
export type CheckStatus = Static<typeof CheckStatusSchema>;

export const OverallStatusSchema = Type.Union([
  Type.Literal("passed"),
  Type.Literal("passed_with_warnings"),
  Type.Literal("blocked"),
  Type.Literal("incomplete"),
  Type.Literal("error"),
]);
export type OverallStatus = Static<typeof OverallStatusSchema>;

export const FindingLocationSchema = Type.Object(
  {
    file: Type.String({ minLength: 1 }),
    /** 1-based everywhere in RVT, including normalized tool output. */
    line: Type.Optional(Type.Integer({ minimum: 1 })),
    column: Type.Optional(Type.Integer({ minimum: 1 })),
    endLine: Type.Optional(Type.Integer({ minimum: 1 })),
    endColumn: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type FindingLocation = Static<typeof FindingLocationSchema>;

export const FindingSourceSchema = Type.Object(
  {
    type: OriginSchema,
    id: Type.String({ minLength: 1 }),
    version: Type.Optional(Type.String()),
    nativeRuleId: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type FindingSource = Static<typeof FindingSourceSchema>;

/** Bounded, redacted evidence values: no secret values, no unbounded tool output. */
export const EvidenceValueSchema = Type.Union([
  Type.String(),
  Type.Number(),
  Type.Boolean(),
  Type.Null(),
]);
export type EvidenceValue = Static<typeof EvidenceValueSchema>;

export const FindingSchema = Type.Object(
  {
    ruleId: Type.String({ minLength: 1 }),
    source: FindingSourceSchema,
    severity: SeveritySchema,
    category: Type.String({ minLength: 1 }),
    title: Type.String({ minLength: 1 }),
    message: Type.String({ minLength: 1 }),
    location: Type.Optional(FindingLocationSchema),
    evidence: Type.Record(Type.String(), EvidenceValueSchema),
    recommendation: Type.Optional(Type.String()),
    documentationUrl: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type Finding = Static<typeof FindingSchema>;

export const CheckScopeSchema = Type.Object(
  {
    type: Type.Union([
      Type.Literal("repository"),
      Type.Literal("workspace"),
      Type.Literal("application"),
      Type.Literal("service"),
      Type.Literal("file"),
    ]),
    id: Type.Optional(Type.String()),
    path: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type CheckScope = Static<typeof CheckScopeSchema>;

export const ToolInfoSchema = Type.Object(
  {
    name: Type.String({ minLength: 1 }),
    version: Type.Optional(Type.String()),
    database: Type.Optional(
      Type.Object(
        {
          version: Type.Optional(Type.String()),
          updatedAt: Type.Optional(Type.String()),
          digest: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type ToolInfo = Static<typeof ToolInfoSchema>;

export const CheckExecutionSchema = Type.Object(
  {
    /** "builtin:RVT-PKG-001", "tool:knip", "custom:db-migrations". */
    checkId: Type.String({ minLength: 1 }),
    kind: OriginSchema,
    status: CheckStatusSchema,
    scope: CheckScopeSchema,
    /** Required for every status except passed/failed; validated by the envelope invariants. */
    reason: Type.Optional(Type.String()),
    findings: Type.Array(FindingSchema),
    durationMs: Type.Number({ minimum: 0 }),
    tool: Type.Optional(ToolInfoSchema),
  },
  { additionalProperties: false },
);
export type CheckExecution = Static<typeof CheckExecutionSchema>;

const CountSchema = Type.Integer({ minimum: 0 });

export const SeverityCountsSchema = Type.Object(
  {
    info: CountSchema,
    low: CountSchema,
    medium: CountSchema,
    high: CountSchema,
    critical: CountSchema,
  },
  { additionalProperties: false },
);
export type SeverityCounts = Static<typeof SeverityCountsSchema>;

export const CheckStatusCountsSchema = Type.Object(
  {
    passed: CountSchema,
    failed: CountSchema,
    skipped: CountSchema,
    not_applicable: CountSchema,
    unavailable: CountSchema,
    error: CountSchema,
  },
  { additionalProperties: false },
);
export type CheckStatusCounts = Static<typeof CheckStatusCountsSchema>;

/** Derived counts; always recomputed from `checks` and `findings`, never trusted from input. */
export const SummarySchema = Type.Object(
  {
    checks: Type.Object(
      {
        total: CountSchema,
        byStatus: CheckStatusCountsSchema,
      },
      { additionalProperties: false },
    ),
    findings: Type.Object(
      {
        total: CountSchema,
        blocking: CountSchema,
        bySeverity: SeverityCountsSchema,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
export type Summary = Static<typeof SummarySchema>;
