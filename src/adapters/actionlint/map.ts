import { normalizeFinding, toolSource } from "../../core/result/normalize.js";
import type { Finding, Severity } from "../../core/result/types.js";
import type { ActionlintIssue } from "./parse.js";

/** Check id shared by every actionlint finding and the eventual check execution. */
export const ACTIONLINT_CHECK_ID = "tool:actionlint";

interface KindMeta {
  severity: Severity;
  title: string;
}

/**
 * Severity per actionlint error kind. A workflow that cannot be parsed or whose
 * expressions are invalid breaks CI (high); a script-quality issue is medium.
 * An unknown kind falls back to medium, never upward to a blocking severity.
 */
export const ACTIONLINT_KIND_META: Readonly<Record<string, KindMeta>> = {
  "syntax-check": { severity: "high", title: "Workflow syntax error" },
  expression: { severity: "high", title: "Workflow expression error" },
  shellcheck: { severity: "medium", title: "Workflow shell script issue" },
  pyflakes: { severity: "medium", title: "Workflow Python script issue" },
};

const FALLBACK_META: KindMeta = { severity: "medium", title: "Workflow issue" };

/**
 * Maps normalized actionlint issues to contract-v1 findings. The error kind
 * becomes the native rule id, so nothing actionlint reported is lost on the way.
 */
export function mapActionlintIssues(issues: readonly ActionlintIssue[]): Finding[] {
  return issues.map((issue) => findingFor(issue));
}

function findingFor(issue: ActionlintIssue): Finding {
  const meta = ACTIONLINT_KIND_META[issue.kind ?? ""] ?? FALLBACK_META;
  return normalizeFinding({
    ruleId: ACTIONLINT_CHECK_ID,
    source: toolSource({
      id: "actionlint",
      nativeRuleId: issue.kind === undefined ? "actionlint" : `actionlint:${issue.kind}`,
    }),
    severity: meta.severity,
    category: "ci",
    title: meta.title,
    message: issue.message,
    location: { file: issue.file, line: issue.line, column: issue.column },
    evidence: issue.kind === undefined ? {} : { kind: issue.kind },
    recommendation: "Fix the reported workflow issue; run actionlint by hand for the full context.",
  });
}
