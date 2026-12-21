import { createHash } from "node:crypto";
import type { ResultEnvelope } from "../core/result/envelope.js";
import type { Finding, Severity } from "../core/result/types.js";

/** Official SARIF 2.1.0 schema location, written into every exported document. */
export const SARIF_SCHEMA_URL =
  "https://docs.oasis-open.org/sarif/sarif/v2.1.0/cs01/schemas/sarif-schema-2.1.0.json";

/** Fingerprint key; the value is stable across runs and platforms. */
export const SARIF_FINGERPRINT_KEY = "rvt/v1";

/**
 * Renders the result envelope as one SARIF 2.1.0 log. Only findings with a real
 * location are exported (SARIF is location-oriented); the JSON and terminal
 * reports keep every finding. Deterministic: no timestamps, stable key order.
 */
export function renderSarif(envelope: ResultEnvelope): string {
  return `${JSON.stringify(sarifLog(envelope), null, 2)}\n`;
}

/** The SARIF document as plain data, so contract tests can assert on it. */
export function sarifLog(envelope: ResultEnvelope): Record<string, unknown> {
  const located = envelope.findings.filter(
    (finding): finding is Finding & { location: NonNullable<Finding["location"]> } =>
      finding.location !== undefined,
  );
  const ruleIds = [...new Set(located.map((finding) => finding.ruleId))];

  return {
    $schema: SARIF_SCHEMA_URL,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "rvt",
            version: envelope.rvtVersion,
            rules: ruleIds.map((ruleId) => ruleMetadata(ruleId, located)),
          },
        },
        results: located.map((finding) => result(finding, ruleIds.indexOf(finding.ruleId))),
      },
    ],
  };
}

function ruleMetadata(
  ruleId: string,
  findings: ReadonlyArray<Finding & { location: NonNullable<Finding["location"]> }>,
): Record<string, unknown> {
  const first = findings.find((finding) => finding.ruleId === ruleId);
  return {
    id: ruleId,
    shortDescription: { text: first?.title ?? ruleId },
    properties: { category: first?.category ?? "unknown" },
  };
}

function result(
  finding: Finding & { location: NonNullable<Finding["location"]> },
  ruleIndex: number,
): Record<string, unknown> {
  const { location } = finding;
  return {
    ruleId: finding.ruleId,
    ruleIndex,
    level: level(finding.severity),
    message: { text: finding.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: location.file.replace(/\\/g, "/") },
          ...(location.line === undefined
            ? {}
            : {
                region: {
                  startLine: location.line,
                  ...(location.column === undefined ? {} : { startColumn: location.column }),
                  ...(location.endLine === undefined ? {} : { endLine: location.endLine }),
                  ...(location.endColumn === undefined ? {} : { endColumn: location.endColumn }),
                },
              }),
        },
      },
    ],
    partialFingerprints: { [SARIF_FINGERPRINT_KEY]: fingerprint(finding) },
    properties: {
      sourceType: finding.source.type,
      sourceId: finding.source.id,
      ...(finding.source.nativeRuleId === undefined
        ? {}
        : { nativeRuleId: finding.source.nativeRuleId }),
      severity: finding.severity,
      category: finding.category,
    },
  };
}

/** RVT severity to SARIF level: blocking findings are errors, informational ones notes. */
function level(severity: Severity): "error" | "warning" | "note" {
  if (severity === "critical" || severity === "high") {
    return "error";
  }
  return severity === "medium" ? "warning" : "note";
}

/** Stable across runs and platforms: no timestamps, no absolute paths, fixed field order. */
function fingerprint(finding: Finding): string {
  const parts = [
    finding.ruleId,
    finding.source.type,
    finding.source.id,
    finding.source.nativeRuleId ?? "",
    finding.location?.file ?? "",
    String(finding.location?.line ?? ""),
    String(finding.location?.column ?? ""),
    finding.message,
  ];
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}
