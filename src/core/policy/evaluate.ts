import { DEFAULT_FAIL_ON, type ExitCode, summarize } from "../result/envelope.js";
import type {
  CheckExecution,
  CheckStatus,
  Finding,
  OverallStatus,
  Severity,
  Summary,
} from "../result/types.js";

export interface PolicyResult {
  status: OverallStatus;
  exitCode: ExitCode;
  summary: Summary;
}

/** A check that did not produce an answer; `not_applicable` is not a warning. */
const WARNING_STATUSES: ReadonlySet<CheckStatus> = new Set<CheckStatus>([
  "skipped",
  "unavailable",
  "error",
]);

/**
 * Stage 1 policy stub: no required checks and no global error input yet, so it
 * only decides between passed, passed_with_warnings and blocked. Required-check
 * handling (`incomplete`, exit 2) arrives with the profile/tool stage.
 */
export function evaluatePolicy(
  checks: readonly CheckExecution[],
  findings: readonly Finding[],
  failOn: Severity = DEFAULT_FAIL_ON,
): PolicyResult {
  const summary = summarize(checks, findings, failOn);

  if (summary.findings.blocking > 0) {
    return { status: "blocked", exitCode: 1, summary };
  }

  const hasWarnings =
    summary.findings.total > 0 || checks.some((check) => WARNING_STATUSES.has(check.status));
  if (hasWarnings) {
    return { status: "passed_with_warnings", exitCode: 0, summary };
  }

  return { status: "passed", exitCode: 0, summary };
}
