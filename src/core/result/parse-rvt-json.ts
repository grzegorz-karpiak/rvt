import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { redactExcerpt } from "../../process/redact.js";
import {
  EvidenceValueSchema,
  FindingLocationSchema,
  type Finding,
  type Severity,
  SeveritySchema,
} from "./types.js";

/** Longest text kept from one user-supplied string; the contract stays bounded. */
export const CUSTOM_TEXT_LIMIT = 2_000;

/** Longest evidence value kept from one user-supplied entry. */
export const CUSTOM_EVIDENCE_LIMIT = 500;

/** Most findings accepted from one custom check; more is treated as malformed. */
export const CUSTOM_FINDING_LIMIT = 1_000;

/**
 * One finding as a custom check may report it. `source` is deliberately absent:
 * RVT fills it from the check, so a payload can never claim another origin.
 */
export const CustomFindingInputSchema = Type.Object(
  {
    ruleId: Type.String({ minLength: 1, maxLength: 200 }),
    /** Falls back to the check's configured severity when omitted. */
    severity: Type.Optional(SeveritySchema),
    category: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    title: Type.String({ minLength: 1 }),
    message: Type.String({ minLength: 1 }),
    location: Type.Optional(FindingLocationSchema),
    evidence: Type.Optional(Type.Record(Type.String(), EvidenceValueSchema)),
    recommendation: Type.Optional(Type.String()),
    documentationUrl: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type CustomFindingInput = Static<typeof CustomFindingInputSchema>;

/** The documented `rvt-json` stdout contract: one object with a findings array. */
export const CustomPayloadSchema = Type.Object(
  {
    findings: Type.Array(CustomFindingInputSchema, { maxItems: CUSTOM_FINDING_LIMIT }),
  },
  { additionalProperties: false },
);
export type CustomPayload = Static<typeof CustomPayloadSchema>;

export interface ParseRvtJsonInput {
  /** Raw stdout of the custom check. */
  stdout: string;
  /** The check's report id, e.g. "custom:lint". */
  checkId: string;
  /** Literal secret values to redact from every text field. */
  secrets?: Iterable<string>;
  /** Severity for findings that omit one; defaults to `high`. */
  defaultSeverity?: Severity;
  /** Origin recorded on every finding; defaults to `custom`. */
  sourceType?: "custom" | "tool";
  /** Source id recorded on every finding; defaults to the check id. */
  sourceId?: string;
}

export type ParseRvtJsonResult =
  { ok: true; findings: Finding[] } | { ok: false; code: "RVT_PARSE_ERROR"; message: string };

/**
 * Validates a custom check's `rvt-json` stdout and normalizes it into contract
 * findings. Every failure is a typed parse error with a bounded reason; the raw
 * payload is never echoed (it may hold secrets).
 */
export function parseRvtJson(input: ParseRvtJsonInput): ParseRvtJsonResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.stdout);
  } catch (error) {
    return fail(`stdout is not valid JSON: ${errorMessage(error)}`);
  }

  if (!Value.Check(CustomPayloadSchema, parsed)) {
    const [first] = Value.Errors(CustomPayloadSchema, parsed);
    return fail(
      first === undefined
        ? "payload does not match the rvt-json contract"
        : `payload does not match the rvt-json contract at ${first.path === "" ? "/" : first.path}: ${first.message}`,
    );
  }

  const payload = parsed as CustomPayload;
  const findings = payload.findings.map((entry) => normalizeFinding(entry, input));
  return { ok: true, findings };
}

/**
 * The single finding an `exit-code` failure reports. The stderr excerpt is
 * already redacted by the caller when one is supplied.
 */
export function exitCodeFinding(input: {
  checkId: string;
  exitCode: number | null;
  signal: string | null;
  severity: Severity;
  stderrExcerpt?: string;
}): Finding {
  const ended =
    input.exitCode === null
      ? `was terminated${input.signal === null ? "" : ` by ${input.signal}`}`
      : `exited with code ${input.exitCode}`;
  const detail = input.stderrExcerpt === undefined ? "" : `: ${input.stderrExcerpt}`;
  return {
    ruleId: input.checkId,
    source: { type: "custom", id: input.checkId },
    severity: input.severity,
    category: "custom",
    title: `Custom check "${input.checkId}" failed`,
    message: bounded(`Custom check "${input.checkId}" ${ended}${detail}`),
    evidence: { exitCode: input.exitCode },
  };
}

function normalizeFinding(entry: CustomFindingInput, input: ParseRvtJsonInput): Finding {
  const clean = (text: string, limit = CUSTOM_TEXT_LIMIT): string =>
    bounded(redact(text, input.secrets), limit);

  const finding: Finding = {
    ruleId: `${input.checkId}:${entry.ruleId}`,
    source: {
      type: input.sourceType ?? "custom",
      id: input.sourceId ?? input.checkId,
    },
    severity: entry.severity ?? input.defaultSeverity ?? "high",
    category: entry.category ?? "custom",
    title: clean(entry.title),
    message: clean(entry.message),
    evidence: normalizeEvidence(entry.evidence, clean),
  };
  if (entry.location !== undefined) {
    finding.location = entry.location;
  }
  if (entry.recommendation !== undefined) {
    finding.recommendation = clean(entry.recommendation);
  }
  if (entry.documentationUrl !== undefined) {
    finding.documentationUrl = clean(entry.documentationUrl);
  }
  return finding;
}

function normalizeEvidence(
  evidence: Record<string, string | number | boolean | null> | undefined,
  clean: (text: string, limit?: number) => string,
): Record<string, string | number | boolean | null> {
  const normalized: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(evidence ?? {})) {
    normalized[key] = typeof value === "string" ? clean(value, CUSTOM_EVIDENCE_LIMIT) : value;
  }
  return normalized;
}

function redact(text: string, secrets: Iterable<string> | undefined): string {
  return redactExcerpt(text, CUSTOM_TEXT_LIMIT, secrets === undefined ? {} : { secrets }).text;
}

/** Bounds text by code points without splitting a surrogate pair. */
function bounded(text: string, limit = CUSTOM_TEXT_LIMIT): string {
  const characters = Array.from(text);
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("")}…`;
}

function fail(message: string): ParseRvtJsonResult {
  return { ok: false, code: "RVT_PARSE_ERROR", message: bounded(message) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
