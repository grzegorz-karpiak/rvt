import { mapSeverity, normalizeFinding, toolSource } from "../../core/result/normalize.js";
import type { Finding, Severity } from "../../core/result/types.js";
import type { TrivyFinding, TrivySecret, TrivyVulnerability } from "./parse.js";

/** Check id shared by every Trivy finding and the eventual check execution. */
export const TRIVY_CHECK_ID = "tool:trivy";

/**
 * Severity per Trivy severity name. Keys are lowercase so the shared mapper
 * matches Trivy's uppercase names and any other casing; an unknown name falls
 * back to `info`, never upward.
 */
export const TRIVY_SEVERITY: Readonly<Record<string, Severity>> = {
  critical: "critical",
  high: "high",
  medium: "medium",
  low: "low",
  unknown: "info",
};

/**
 * Maps normalized Trivy findings to contract-v1 findings. The native advisory
 * or rule id becomes the native rule id, so nothing Trivy reported is lost on
 * the way while secret values stay out of the model.
 */
export function mapTrivyFindings(findings: readonly TrivyFinding[]): Finding[] {
  return findings.map((finding) =>
    finding.kind === "vulnerability" ? mapVulnerability(finding) : mapSecret(finding),
  );
}

function mapVulnerability(finding: TrivyVulnerability): Finding {
  return normalizeFinding({
    ruleId: TRIVY_CHECK_ID,
    source: toolSource({ id: "trivy", nativeRuleId: `trivy:${finding.vulnerabilityId}` }),
    severity: mapSeverity(finding.severity ?? "", TRIVY_SEVERITY),
    category: "vulnerability",
    title: "Vulnerable dependency",
    message: vulnerabilityMessage(finding),
    location: { file: finding.target },
    evidence: {
      vulnerabilityId: finding.vulnerabilityId,
      package: finding.packageName,
      installedVersion: finding.installedVersion,
      fixedVersion: finding.fixedVersion,
      severity: finding.severity,
    },
    recommendation:
      finding.fixedVersion === undefined
        ? "Upgrade to a fixed version."
        : `Upgrade to ${finding.fixedVersion} or later.`,
  });
}

function vulnerabilityMessage(finding: TrivyVulnerability): string {
  const subject =
    finding.packageName === undefined
      ? "A dependency"
      : finding.installedVersion === undefined
        ? finding.packageName
        : `${finding.packageName}@${finding.installedVersion}`;
  const fix = finding.fixedVersion === undefined ? "" : `; fixed in ${finding.fixedVersion}`;
  return `${subject} is affected by ${finding.vulnerabilityId}${fix}.`;
}

function mapSecret(finding: TrivySecret): Finding {
  return normalizeFinding({
    ruleId: TRIVY_CHECK_ID,
    source: toolSource({ id: "trivy", nativeRuleId: `trivy:secret:${finding.ruleId}` }),
    severity: mapSeverity(finding.severity ?? "", TRIVY_SEVERITY),
    category: "secret",
    title: "Exposed secret",
    message: secretMessage(finding),
    location: { file: finding.target, line: finding.startLine, endLine: finding.endLine },
    evidence: { ruleId: finding.ruleId, category: finding.category },
    recommendation: "Remove the secret from the repository and rotate it.",
  });
}

function secretMessage(finding: TrivySecret): string {
  const subject = finding.category === undefined ? "a secret" : `a secret (${finding.category})`;
  const line = finding.startLine === undefined ? "" : ` at line ${finding.startLine}`;
  return `Trivy detected ${subject} in ${finding.target}${line}.`;
}
