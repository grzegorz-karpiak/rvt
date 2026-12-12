import { evaluatePolicy } from "../policy/evaluate.js";
import { listRules } from "../registry/registry.js";
import type { RuleDefinition, RuleOutcome } from "../registry/types.js";
import {
  DEFAULT_FAIL_ON,
  type ProfileName,
  RESULT_SCHEMA_VERSION,
  type ResultEnvelope,
} from "../result/envelope.js";
import { sortChecks, sortFindings } from "../result/sort.js";
import type { CheckExecution, Finding, Severity } from "../result/types.js";
import type { SkippedRule } from "../scheduler/select.js";
import type { StackModel } from "../stack/model.js";

export interface RuleRun {
  rule: RuleDefinition;
  outcome: RuleOutcome;
  durationMs: number;
}

export interface AssembleInput {
  rvtVersion: string;
  /** Absolute, normalized repository root. */
  root: string;
  stack: StackModel;
  /** Rule outcomes; check order is enforced by the registry, not by this array. */
  runs: readonly RuleRun[];
  /** Rules excluded by the profile or `--rule`; rendered as skipped executions. */
  skipped?: readonly SkippedRule[];
  /** ISO 8601, supplied by the caller so assembly stays deterministic. */
  startedAt: string;
  durationMs: number;
  profile?: ProfileName;
  failOn?: Severity;
}

/**
 * Builds the result envelope from rule outcomes and the policy stub. Timestamps
 * and durations are inputs, never read from the clock, so two calls with the same
 * input produce byte-identical JSON.
 */
export function assembleReport(input: AssembleInput): ResultEnvelope {
  const order = listRules().map((rule) => builtinCheckId(rule.id));
  const executions = [
    ...input.runs.map(toCheckExecution),
    ...(input.skipped ?? []).map(toSkippedExecution),
  ];
  const checks = sortChecks(executions, order);
  const findings = sortFindings(checks.flatMap((check) => check.findings));
  const policy = evaluatePolicy(checks, findings, input.failOn ?? DEFAULT_FAIL_ON);

  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    rvtVersion: input.rvtVersion,
    run: {
      profile: input.profile ?? "quick",
      failOn: input.failOn ?? DEFAULT_FAIL_ON,
      root: input.root,
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      config: { path: null, source: "defaults", hash: null },
      exitCode: policy.exitCode,
      status: policy.status,
    },
    stack: input.stack,
    checks,
    findings,
    summary: policy.summary,
  };
}

function builtinCheckId(ruleId: string): string {
  return `builtin:${ruleId}`;
}

function toSkippedExecution({ rule, reason }: SkippedRule): CheckExecution {
  return {
    checkId: builtinCheckId(rule.id),
    kind: "builtin",
    status: "skipped",
    scope: { type: "repository" },
    reason,
    findings: [],
    durationMs: 0,
  };
}

function toCheckExecution(run: RuleRun): CheckExecution {
  // A note means the rule could not evaluate (e.g. an unreadable manifest). The
  // contract has no note field, so it becomes `unavailable` with the note as the
  // reason instead of a silent pass. A note also wins over `notApplicable`: when
  // the inputs could not be read, "does not apply" cannot be trusted either.
  const note = run.outcome.note;
  const notApplicable = run.outcome.notApplicable;
  const findings: Finding[] = sortFindings(run.outcome.findings);
  const base = {
    checkId: builtinCheckId(run.rule.id),
    kind: "builtin" as const,
    scope: { type: "repository" as const },
    findings,
    durationMs: run.durationMs,
  };

  if (findings.length > 0) {
    return { ...base, status: "failed" };
  }
  if (note !== undefined && note.trim() !== "") {
    return { ...base, status: "unavailable", reason: note };
  }
  if (notApplicable !== undefined && notApplicable.trim() !== "") {
    return { ...base, status: "not_applicable", reason: notApplicable };
  }
  return { ...base, status: "passed" };
}
