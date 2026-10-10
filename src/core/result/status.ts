import { isBlockingSeverity } from "./types.js";
import type { CheckExecution, CheckStatus, Finding, OverallStatus, Severity } from "./types.js";

/** Statuses that mean the check did not produce a trustworthy answer. */
export const NON_SUCCESS_STATUSES: ReadonlySet<CheckStatus> = new Set<CheckStatus>([
  "skipped",
  "unavailable",
  "error",
]);

/** Statuses that must explain themselves (`not_applicable` records why it does not apply). */
export const REASON_REQUIRED_STATUSES: ReadonlySet<CheckStatus> = new Set<CheckStatus>([
  "skipped",
  "not_applicable",
  "unavailable",
  "error",
]);

/** A check that did not produce an answer; `not_applicable` and `failed` are handled separately. */
export const WARNING_STATUSES: ReadonlySet<CheckStatus> = NON_SUCCESS_STATUSES;

export type OverallExitCode = 0 | 1 | 2;

/** Exit code per overall status; the policy and the contract validator share it. */
export const OVERALL_STATUS_EXIT_CODES: Record<OverallStatus, OverallExitCode> = {
  passed: 0,
  passed_with_warnings: 0,
  blocked: 1,
  incomplete: 2,
  error: 2,
};

export interface OverallStatusInput {
  checks: readonly CheckExecution[];
  findings: readonly Finding[];
  failOn: Severity;
  /** Check ids that must succeed; a required check that did not run makes the run incomplete. */
  requiredChecks?: readonly string[] | undefined;
  /** A configuration, IO or internal failure outside any single check. */
  globalError?: boolean | undefined;
}

/**
 * Overall status, first match wins (architecture-plan §2.7): a global error,
 * then a required check that did not run, then a blocking finding, then
 * warnings, otherwise passed. `--fail-on` only changes the blocking step; it
 * never turns a check that did not run into a pass.
 */
export function deriveOverallStatus(input: OverallStatusInput): OverallStatus {
  if (input.globalError === true) {
    return "error";
  }

  const required = input.requiredChecks ?? [];
  if (required.length > 0) {
    const byId = new Map(input.checks.map((check) => [check.checkId, check]));
    for (const id of required) {
      const check = byId.get(id);
      // A required check absent from the run has not run either.
      if (check === undefined || NON_SUCCESS_STATUSES.has(check.status)) {
        return "incomplete";
      }
    }
  }

  if (input.findings.some((finding) => isBlockingSeverity(finding.severity, input.failOn))) {
    return "blocked";
  }

  const hasWarnings =
    input.findings.length > 0 ||
    input.checks.some((check) => check.status === "failed" || WARNING_STATUSES.has(check.status));
  if (hasWarnings) {
    return "passed_with_warnings";
  }

  return "passed";
}
