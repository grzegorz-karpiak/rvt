import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { redactExcerpt } from "../../process/redact.js";
import { CUSTOM_TEXT_LIMIT } from "./parse-rvt-json.js";
import type { Finding, Severity } from "./types.js";

/** The only SARIF version this stage accepts. */
export const SARIF_VERSION = "2.1.0";

/** Most runs and results read from one document; beyond that the input is refused. */
export const MAX_SARIF_RUNS = 10;
export const MAX_SARIF_RESULTS = 1_000;

const SarifLevelSchema = Type.Union([
  Type.Literal("none"),
  Type.Literal("note"),
  Type.Literal("warning"),
  Type.Literal("error"),
]);

// The subset of SARIF RVT reads. Unlike rvt.config.json, SARIF is an external
// standard: unknown members are tolerated, but every member we read is typed.
const SarifMessageSchema = Type.Object(
  { text: Type.Optional(Type.String()) },
  { additionalProperties: true },
);
const SarifRuleSchema = Type.Object(
  {
    id: Type.Optional(Type.String()),
    shortDescription: Type.Optional(SarifMessageSchema),
    defaultConfiguration: Type.Optional(
      Type.Object({ level: Type.Optional(SarifLevelSchema) }, { additionalProperties: true }),
    ),
    properties: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: true },
);
const SarifDriverSchema = Type.Object(
  {
    name: Type.Optional(Type.String()),
    version: Type.Optional(Type.String()),
    rules: Type.Optional(Type.Array(SarifRuleSchema, { maxItems: MAX_SARIF_RESULTS })),
  },
  { additionalProperties: true },
);
const SarifRegionSchema = Type.Object(
  {
    startLine: Type.Optional(Type.Integer({ minimum: 1 })),
    startColumn: Type.Optional(Type.Integer({ minimum: 1 })),
    endLine: Type.Optional(Type.Integer({ minimum: 1 })),
    endColumn: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: true },
);
const SarifLocationSchema = Type.Object(
  {
    physicalLocation: Type.Optional(
      Type.Object(
        {
          artifactLocation: Type.Optional(
            Type.Object({ uri: Type.Optional(Type.String()) }, { additionalProperties: true }),
          ),
          region: Type.Optional(SarifRegionSchema),
        },
        { additionalProperties: true },
      ),
    ),
  },
  { additionalProperties: true },
);
const SarifResultSchema = Type.Object(
  {
    ruleId: Type.Optional(Type.String()),
    ruleIndex: Type.Optional(Type.Integer({ minimum: 0 })),
    level: Type.Optional(SarifLevelSchema),
    message: SarifMessageSchema,
    locations: Type.Optional(Type.Array(SarifLocationSchema, { maxItems: 100 })),
    properties: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: true },
);
const SarifRunSchema = Type.Object(
  {
    tool: Type.Object({ driver: SarifDriverSchema }, { additionalProperties: true }),
    results: Type.Optional(Type.Array(SarifResultSchema, { maxItems: MAX_SARIF_RESULTS })),
  },
  { additionalProperties: true },
);

/** The validated subset of one SARIF 2.1.0 log. */
export const SarifLogSchema = Type.Object(
  {
    version: Type.String(),
    runs: Type.Array(SarifRunSchema, { minItems: 1, maxItems: MAX_SARIF_RUNS }),
  },
  { additionalProperties: true },
);
export type SarifLog = {
  version: string;
  runs: Array<{
    tool: { driver: { name?: string; version?: string; rules?: SarifRule[] } };
    results?: SarifResult[];
  }>;
};
type SarifRule = {
  id?: string;
  shortDescription?: { text?: string };
  defaultConfiguration?: { level?: "none" | "note" | "warning" | "error" };
  properties?: Record<string, unknown>;
};
type SarifResult = {
  ruleId?: string;
  ruleIndex?: number;
  level?: "none" | "note" | "warning" | "error";
  message: { text?: string };
  locations?: Array<{
    physicalLocation?: {
      artifactLocation?: { uri?: string };
      region?: { startLine?: number; startColumn?: number; endLine?: number; endColumn?: number };
    };
  }>;
  properties?: Record<string, unknown>;
};

export interface SarifParseInput {
  /** The raw SARIF document. */
  text: string;
  /** Configured check id, e.g. "tool:my-scanner". */
  checkId: string;
  /** Literal secret values to redact from every text field. */
  secrets?: Iterable<string>;
}

export type SarifParseResult =
  | { ok: true; tool: { name: string; version?: string }; findings: Finding[]; note?: string }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string };

/**
 * Validates the SARIF subset RVT understands and normalizes every result into a
 * contract finding. The input is untrusted: text is bounded and redacted, the
 * raw document is never echoed, and unsupported versions are an error, never an
 * empty pass.
 */
export function parseSarif(input: SarifParseInput): SarifParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text);
  } catch (error) {
    return fail(`stdout is not valid JSON: ${errorMessage(error)}`);
  }

  const version = (parsed as { version?: unknown } | null)?.version;
  if (typeof version === "string" && version !== SARIF_VERSION) {
    return fail(`unsupported SARIF version "${bounded(version)}" (expected ${SARIF_VERSION})`);
  }

  if (!Value.Check(SarifLogSchema, parsed)) {
    const [first] = Value.Errors(SarifLogSchema, parsed);
    return fail(
      first === undefined
        ? "document does not match the supported SARIF 2.1.0 subset"
        : `document does not match the supported SARIF 2.1.0 subset at ${first.path === "" ? "/" : first.path}: ${first.message}`,
    );
  }

  const log = parsed as SarifLog;
  const driver = log.runs[0]?.tool.driver ?? { name: "sarif" };
  const toolName = clean(driver.name ?? "sarif", input.secrets, 200);
  const tool: { name: string; version?: string } =
    driver.version === undefined
      ? { name: toolName }
      : { name: toolName, version: clean(driver.version, input.secrets, 100) };

  const findings: Finding[] = [];
  for (const run of log.runs) {
    const rules = run.tool.driver.rules ?? [];
    for (const result of run.results ?? []) {
      findings.push(toFinding(result, rules, toolName, input.checkId, input.secrets));
    }
  }

  return { ok: true, tool, findings };
}

function toFinding(
  result: SarifResult,
  rules: readonly SarifRule[],
  toolName: string,
  checkId: string,
  secrets: Iterable<string> | undefined,
): Finding {
  const rule =
    result.ruleIndex === undefined
      ? rules.find((candidate) => candidate.id !== undefined && candidate.id === result.ruleId)
      : rules[result.ruleIndex];
  const ruleId = clean(result.ruleId ?? rule?.id ?? "unknown", secrets, 200);
  const level = result.level ?? rule?.defaultConfiguration?.level ?? "warning";
  const securitySeverity = numericProperty(result.properties, rule?.properties);
  const location = firstLocation(result);

  const finding: Finding = {
    ruleId,
    source: { type: "tool", id: toolName, nativeRuleId: ruleId },
    severity: severityFrom(securitySeverity, level),
    category: "tool",
    title: clean(rule?.shortDescription?.text ?? ruleId, secrets, 200),
    message: clean(
      result.message.text ?? "SARIF result without a message",
      secrets,
      CUSTOM_TEXT_LIMIT,
    ),
    evidence: { check: checkId, scanner: toolName },
  };
  if (location !== undefined) {
    finding.location = location;
  }
  return finding;
}

/** First physical location that names a file; regions are kept only where they are valid. */
function firstLocation(result: SarifResult): Finding["location"] {
  for (const location of result.locations ?? []) {
    const physical = location.physicalLocation;
    const uri = physical?.artifactLocation?.uri;
    if (uri === undefined || uri.trim() === "") {
      continue;
    }
    const file = uri.replace(/\\/g, "/").replace(/^file:\/\//, "");
    const region = physical?.region;
    return {
      file,
      ...(region?.startLine === undefined ? {} : { line: region.startLine }),
      ...(region?.startColumn === undefined ? {} : { column: region.startColumn }),
      ...(region?.endLine === undefined ? {} : { endLine: region.endLine }),
      ...(region?.endColumn === undefined ? {} : { endColumn: region.endColumn }),
    };
  }
  return undefined;
}

/**
 * Severity: an explicit CVSS-like `security-severity` wins, then the SARIF
 * level. Documented in docs/custom-tools.md and pinned by tests.
 */
function severityFrom(
  securitySeverity: number | undefined,
  level: "none" | "note" | "warning" | "error",
): Severity {
  if (securitySeverity !== undefined) {
    if (securitySeverity >= 9) {
      return "critical";
    }
    if (securitySeverity >= 7) {
      return "high";
    }
    if (securitySeverity >= 4) {
      return "medium";
    }
    return securitySeverity > 0 ? "low" : "info";
  }
  switch (level) {
    case "error":
      return "high";
    case "warning":
      return "medium";
    case "note":
      return "low";
    default:
      return "info";
  }
}

function numericProperty(
  first: Record<string, unknown> | undefined,
  second: Record<string, unknown> | undefined,
): number | undefined {
  for (const source of [first, second]) {
    const value = source?.["security-severity"];
    const parsed =
      typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

/** Redacts then bounds one untrusted text value. */
function clean(text: string, secrets: Iterable<string> | undefined, limit: number): string {
  return redactExcerpt(text, limit, secrets === undefined ? {} : { secrets }).text;
}

function bounded(text: string): string {
  return clean(text, undefined, 200);
}

function fail(message: string): SarifParseResult {
  return { ok: false, code: "RVT_PARSE_ERROR", message: bounded(message) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
