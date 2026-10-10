import { DEFAULT_FAIL_ON, type ExitCode, summarize } from "../result/envelope.js";
import { deriveOverallStatus, OVERALL_STATUS_EXIT_CODES } from "../result/status.js";
import type { CheckExecution, Finding, OverallStatus, Severity, Summary } from "../result/types.js";

export interface PolicyOptions {
  /** Check ids that must succeed; a required check that did not run makes the run incomplete. */
  requiredChecks?: readonly string[];
  /** A configuration, IO or internal failure outside any single check. */
  globalError?: boolean;
}

export interface PolicyResult {
  status: OverallStatus;
  exitCode: ExitCode;
  summary: Summary;
}

/**
 * Applies the policy to a run: derives the overall status and its exit code,
 * and computes the summary counts from the same checks and findings.
 */
export function evaluatePolicy(
  checks: readonly CheckExecution[],
  findings: readonly Finding[],
  failOn: Severity = DEFAULT_FAIL_ON,
  options: PolicyOptions = {},
): PolicyResult {
  const summary = summarize(checks, findings, failOn);
  const status = deriveOverallStatus({
    checks,
    findings,
    failOn,
    requiredChecks: options.requiredChecks,
    globalError: options.globalError,
  });

  return { status, exitCode: OVERALL_STATUS_EXIT_CODES[status], summary };
}
