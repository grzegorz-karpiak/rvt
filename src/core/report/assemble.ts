import type { RuleConfig } from "../../schema/config.js";
import { evaluatePolicy } from "../policy/evaluate.js";
import { listAdapters } from "../registry/adapters.js";
import type { CustomCheckRun } from "../registry/custom.js";
import type { CustomToolRun } from "../registry/custom-tools.js";
import { listRules } from "../registry/registry.js";
import type { RuleDefinition, RuleOutcome } from "../registry/types.js";
import {
  type ConfigSource,
  DEFAULT_FAIL_ON,
  type ProfileName,
  RESULT_SCHEMA_VERSION,
  type ResultEnvelope,
} from "../result/envelope.js";
import { sortChecks, sortFindings } from "../result/sort.js";
import type { CheckExecution, Finding, Severity } from "../result/types.js";
import type { ToolRun } from "../scheduler/execute.js";
import type {
  SkippedCustomCheck,
  SkippedCustomTool,
  SkippedRule,
  SkippedTool,
} from "../scheduler/select.js";
import type { StackModel } from "../stack/model.js";

export interface RuleRun {
  rule: RuleDefinition;
  outcome: RuleOutcome;
  durationMs: number;
}

/** Where the effective configuration came from; recorded in `run.config`. */
export interface ConfigMetadata {
  path: string | null;
  source: ConfigSource;
  hash: string | null;
}

export interface AssembleInput {
  rvtVersion: string;
  /** Absolute, normalized repository root. */
  root: string;
  stack: StackModel;
  /** Rule outcomes; check order is enforced by the registry, not by this array. */
  runs: readonly RuleRun[];
  /** Rules excluded by the profile, `--rule` or config; rendered as skipped executions. */
  skipped?: readonly SkippedRule[];
  /** Tool checks that ran (or failed to run); assembled after the built-in rules. */
  toolRuns?: readonly ToolRun[];
  /** Tools excluded by the profile or config; rendered as skipped executions. */
  skippedTools?: readonly SkippedTool[];
  /** Custom checks that ran (or failed to run), assembled after the tools. */
  customRuns?: readonly CustomCheckRun[];
  /** Custom checks excluded by the profile, `--no-custom` or config. */
  skippedCustom?: readonly SkippedCustomCheck[];
  /** Custom tools that ran (or failed to run), assembled after the custom checks. */
  customToolRuns?: readonly CustomToolRun[];
  /** Custom tools excluded by the profile or config. */
  skippedCustomTools?: readonly SkippedCustomTool[];
  /** Check ids that must succeed; a required tool that did not answer makes the run incomplete. */
  requiredChecks?: readonly string[];
  /** ISO 8601, supplied by the caller so assembly stays deterministic. */
  startedAt: string;
  durationMs: number;
  profile?: ProfileName;
  failOn?: Severity;
  /** Effective config provenance; defaults to zero-config when absent. */
  config?: ConfigMetadata;
  /** Per-rule overrides; a `severity` is applied to that rule's findings. */
  ruleConfig?: Readonly<Record<string, RuleConfig>>;
}

/**
 * Builds the result envelope from rule outcomes and the policy stub. Timestamps
 * and durations are inputs, never read from the clock, so two calls with the same
 * input produce byte-identical JSON.
 */
export function assembleReport(input: AssembleInput): ResultEnvelope {
  const order = [
    ...listRules().map((rule) => builtinCheckId(rule.id)),
    ...listAdapters().map((adapter) => adapter.checkId),
  ];
  const executions = [
    ...input.runs.map((run) => toCheckExecution(run, input.ruleConfig?.[run.rule.id]?.severity)),
    ...(input.skipped ?? []).map(toSkippedExecution),
    ...(input.toolRuns ?? []).map(toToolExecution),
    ...(input.skippedTools ?? []).map(toSkippedToolExecution),
    ...(input.customRuns ?? []).map(toCustomExecution),
    ...(input.skippedCustom ?? []).map(toSkippedCustomExecution),
    ...(input.customToolRuns ?? []).map(toCustomToolExecution),
    ...(input.skippedCustomTools ?? []).map(toSkippedCustomToolExecution),
  ];
  const checks = sortChecks(executions, order);
  const findings = sortFindings(checks.flatMap((check) => check.findings));
  const policy = evaluatePolicy(
    checks,
    findings,
    input.failOn ?? DEFAULT_FAIL_ON,
    input.requiredChecks === undefined ? {} : { requiredChecks: input.requiredChecks },
  );

  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    rvtVersion: input.rvtVersion,
    run: {
      profile: input.profile ?? "quick",
      failOn: input.failOn ?? DEFAULT_FAIL_ON,
      root: input.root,
      startedAt: input.startedAt,
      durationMs: input.durationMs,
      config: input.config ?? { path: null, source: "defaults", hash: null },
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

/** Tool findings get the same stable order as rule findings. */
function toToolExecution({ execution }: ToolRun): CheckExecution {
  return { ...execution, findings: sortFindings(execution.findings) };
}

/** Custom findings get the same stable order as rule findings. */
function toCustomExecution({ execution }: CustomCheckRun): CheckExecution {
  return { ...execution, findings: sortFindings(execution.findings) };
}

/** Custom tool findings get the same stable order as rule findings. */
function toCustomToolExecution({ execution }: CustomToolRun): CheckExecution {
  return { ...execution, findings: sortFindings(execution.findings) };
}

function toSkippedCustomToolExecution({ tool, reason }: SkippedCustomTool): CheckExecution {
  return {
    checkId: tool.checkId,
    kind: "tool",
    status: "skipped",
    scope: { type: "repository" },
    reason,
    findings: [],
    durationMs: 0,
  };
}

function toSkippedCustomExecution({ check, reason }: SkippedCustomCheck): CheckExecution {
  return {
    checkId: check.checkId,
    kind: "custom",
    status: "skipped",
    scope: { type: "repository" },
    reason,
    findings: [],
    durationMs: 0,
  };
}

function toSkippedToolExecution({ adapter, reason }: SkippedTool): CheckExecution {
  return {
    checkId: adapter.checkId,
    kind: "tool",
    status: "skipped",
    scope: { type: "repository" },
    reason,
    findings: [],
    durationMs: 0,
  };
}

function toCheckExecution(run: RuleRun, severityOverride?: Severity): CheckExecution {
  // A note means the rule could not evaluate (e.g. an unreadable manifest). The
  // contract has no note field, so it becomes `unavailable` with the note as the
  // reason instead of a silent pass. A note also wins over `notApplicable`: when
  // the inputs could not be read, "does not apply" cannot be trusted either.
  const note = run.outcome.note;
  const notApplicable = run.outcome.notApplicable;
  const findings: Finding[] = sortFindings(run.outcome.findings).map((finding) =>
    severityOverride === undefined ? finding : { ...finding, severity: severityOverride },
  );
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
