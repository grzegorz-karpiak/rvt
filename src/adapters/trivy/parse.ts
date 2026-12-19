/**
 * Strict normalization of Trivy's JSON report. Nothing in the document is
 * trusted: every entry is validated, and only the fields the finding contract
 * needs are copied out. Secret values (`Match`, `Code`) are never read into the
 * output, so they cannot leak even when a report contains them in full.
 */

/** One vulnerability as Trivy reported it, reduced to what a finding needs. */
export interface TrivyVulnerability {
  kind: "vulnerability";
  /** Target the vulnerability was reported in (a lockfile path). */
  target: string;
  /** Native advisory id, for example "CVE-2020-8203". */
  vulnerabilityId: string;
  packageName?: string;
  installedVersion?: string;
  fixedVersion?: string;
  /** Native severity name; mapped by the finding mapper, never guessed here. */
  severity?: string;
}

/** One exposed secret; the value itself is deliberately not part of the model. */
export interface TrivySecret {
  kind: "secret";
  /** File the secret was found in. */
  target: string;
  /** Native rule id, for example "aws-access-key-id". */
  ruleId: string;
  category?: string;
  severity?: string;
  /** 1-based line; Trivy already reports 1-based positions. */
  startLine?: number;
  endLine?: number;
}

export type TrivyFinding = TrivyVulnerability | TrivySecret;

export type TrivyParseResult =
  | { ok: true; findings: TrivyFinding[] }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

/** Trivy JSON schema version this parser understands. */
export const TRIVY_SCHEMA_VERSION = 2;

const HINT = "Run trivy fs --format json by hand in the project to see its output.";

/**
 * Parses a Trivy filesystem report. A structurally invalid document is a
 * typed error, never an empty pass; `Results` absent or null is a valid empty
 * report.
 */
export function parseTrivyReport(stdout: string): TrivyParseResult {
  const body = stdout.trim();
  if (body === "") {
    return invalid("Trivy produced no output");
  }

  let document: unknown;
  try {
    document = JSON.parse(body);
  } catch (error) {
    return invalid(
      `Trivy produced invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isRecord(document)) {
    return invalid("Trivy's JSON report is not an object");
  }
  if (typeof document.SchemaVersion !== "number") {
    return invalid("Trivy's SchemaVersion is missing or not a number");
  }
  if (document.SchemaVersion !== TRIVY_SCHEMA_VERSION) {
    return invalid(
      `Trivy's SchemaVersion ${document.SchemaVersion} is not supported (expected ${TRIVY_SCHEMA_VERSION})`,
    );
  }

  const results = document.Results;
  if (results === undefined || results === null) {
    return { ok: true, findings: [] };
  }
  if (!Array.isArray(results)) {
    return invalid("Trivy's Results field is not an array");
  }

  const findings: TrivyFinding[] = [];
  for (const [index, result] of results.entries()) {
    if (!isRecord(result)) {
      return invalid(`Trivy's Results[${index}] is not an object`);
    }
    const target = text(result.Target);
    if (target === undefined) {
      return invalid(`Trivy's Results[${index}] has no Target`);
    }

    const vulnerabilities = result.Vulnerabilities;
    if (vulnerabilities !== undefined && vulnerabilities !== null) {
      if (!Array.isArray(vulnerabilities)) {
        return invalid(`Trivy's Results[${index}].Vulnerabilities is not an array`);
      }
      for (const [entryIndex, entry] of vulnerabilities.entries()) {
        const vulnerabilityId = isRecord(entry) ? text(entry.VulnerabilityID) : undefined;
        if (!isRecord(entry) || vulnerabilityId === undefined) {
          return invalid(
            `Trivy's Results[${index}].Vulnerabilities[${entryIndex}] has no VulnerabilityID`,
          );
        }
        findings.push(toVulnerability(target, vulnerabilityId, entry));
      }
    }

    const secrets = result.Secrets;
    if (secrets !== undefined && secrets !== null) {
      if (!Array.isArray(secrets)) {
        return invalid(`Trivy's Results[${index}].Secrets is not an array`);
      }
      for (const [entryIndex, entry] of secrets.entries()) {
        const ruleId = isRecord(entry) ? text(entry.RuleID) : undefined;
        if (!isRecord(entry) || ruleId === undefined) {
          return invalid(`Trivy's Results[${index}].Secrets[${entryIndex}] has no RuleID`);
        }
        findings.push(toSecret(target, ruleId, entry));
      }
    }
  }

  return { ok: true, findings };
}

/** Copies the whitelisted vulnerability fields; everything else is dropped. */
function toVulnerability(
  target: string,
  vulnerabilityId: string,
  entry: Record<string, unknown>,
): TrivyVulnerability {
  const packageName = text(entry.PkgName);
  const installedVersion = text(entry.InstalledVersion);
  const fixedVersion = text(entry.FixedVersion);
  const severity = text(entry.Severity);
  return {
    kind: "vulnerability",
    target,
    vulnerabilityId,
    ...(packageName === undefined ? {} : { packageName }),
    ...(installedVersion === undefined ? {} : { installedVersion }),
    ...(fixedVersion === undefined ? {} : { fixedVersion }),
    ...(severity === undefined ? {} : { severity }),
  };
}

/**
 * Copies the whitelisted secret fields. `Match` and `Code` are intentionally
 * never read: they repeat the secret value.
 */
function toSecret(target: string, ruleId: string, entry: Record<string, unknown>): TrivySecret {
  const category = text(entry.Category);
  const severity = text(entry.Severity);
  const startLine = positiveInteger(entry.StartLine);
  const endLine = positiveInteger(entry.EndLine);
  return {
    kind: "secret",
    target,
    ruleId,
    ...(category === undefined ? {} : { category }),
    ...(severity === undefined ? {} : { severity }),
    ...(startLine === undefined ? {} : { startLine }),
    ...(endLine === undefined ? {} : { endLine }),
  };
}

function invalid(message: string): TrivyParseResult {
  return { ok: false, code: "RVT_PARSE_ERROR", message, hint: HINT };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
