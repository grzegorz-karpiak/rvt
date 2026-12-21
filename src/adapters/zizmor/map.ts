import {
  boundedText,
  mapSeverity,
  normalizeFinding,
  toolSource,
} from "../../core/result/normalize.js";
import type { Finding, Severity } from "../../core/result/types.js";
import type { ZizmorIssue } from "./parse.js";

/** Check id shared by every zizmor finding and the eventual check execution. */
export const ZIZMOR_CHECK_ID = "tool:zizmor";

/**
 * zizmor already grades its findings (Informational…Critical). The table is
 * explicit and case-insensitive through `mapSeverity`; an unknown value falls
 * back to medium, never upward to a blocking severity.
 */
export const ZIZMOR_SEVERITY_MAP: Readonly<Record<string, Severity>> = {
  informational: "info",
  info: "info",
  low: "low",
  medium: "medium",
  high: "high",
  critical: "critical",
};

/**
 * Maps normalized zizmor issues to contract-v1 findings. The native audit id
 * is preserved, so nothing zizmor reported is lost on the way.
 */
export function mapZizmorIssues(issues: readonly ZizmorIssue[]): Finding[] {
  return issues.map((issue) => findingFor(issue));
}

function findingFor(issue: ZizmorIssue): Finding {
  return normalizeFinding({
    ruleId: ZIZMOR_CHECK_ID,
    source: toolSource({ id: "zizmor", nativeRuleId: `zizmor:${issue.audit}` }),
    severity: mapSeverity(issue.severity, ZIZMOR_SEVERITY_MAP, "medium"),
    category: "ci",
    title: `Workflow security issue (${issue.audit})`,
    message: boundedText(issue.message ?? issue.description),
    location:
      issue.file === undefined
        ? undefined
        : { file: issue.file, line: issue.line, column: issue.column },
    evidence: {
      audit: issue.audit,
      ...(issue.confidence === undefined ? {} : { confidence: issue.confidence }),
    },
    recommendation:
      "Review the audit and fix the affected workflow step; zizmor names it in the report.",
    documentationUrl: issue.url,
  });
}
