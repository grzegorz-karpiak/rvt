import { toPosixPath } from "../stack/evidence.js";
import type { EvidenceValue, Finding, FindingLocation, FindingSource, Severity } from "./types.js";

/** Default character budget of one evidence string. */
export const DEFAULT_EVIDENCE_LENGTH = 200;

/** Default number of evidence entries kept per finding. */
export const DEFAULT_EVIDENCE_ENTRIES = 16;

/**
 * Tool rows are frequently 0-based while RVT is 1-based everywhere. Returns
 * `undefined` for anything that cannot be a row, so a bad value is dropped
 * instead of becoming a wrong line number.
 */
export function toOneBased(row: number): number | undefined {
  return Number.isInteger(row) && row >= 0 ? row + 1 : undefined;
}

/** A location as a tool reported it; values are validated, never trusted. */
export interface RawLocation {
  file: string;
  line?: number | undefined;
  column?: number | undefined;
  endLine?: number | undefined;
  endColumn?: number | undefined;
}

function positiveInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/**
 * Validates a tool location: POSIX file path and 1-based positive integers
 * only. Invalid line/column values are dropped, never clamped into a wrong
 * place; an empty file makes the whole location meaningless.
 */
export function normalizeLocation(input: RawLocation): FindingLocation | undefined {
  const file = toPosixPath(input.file.trim());
  if (file === "") {
    return undefined;
  }
  const line = positiveInteger(input.line);
  const column = positiveInteger(input.column);
  const endLine = positiveInteger(input.endLine);
  const endColumn = positiveInteger(input.endColumn);
  return {
    file,
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn }),
  };
}

export interface ToolSourceInput {
  id: string;
  version?: string | undefined;
  nativeRuleId?: string | undefined;
}

/** Source metadata of a tool finding; the native rule id is preserved verbatim. */
export function toolSource(input: ToolSourceInput): FindingSource {
  return {
    type: "tool",
    id: input.id,
    ...(input.version === undefined ? {} : { version: input.version }),
    ...(input.nativeRuleId === undefined ? {} : { nativeRuleId: input.nativeRuleId }),
  };
}

/**
 * Maps a native severity or issue name through the adapter's explicit table.
 * An unknown name never guesses upward: it falls back to `info` by default.
 */
export function mapSeverity(
  native: string,
  table: Readonly<Record<string, Severity>>,
  fallback: Severity = "info",
): Severity {
  const key = native.trim();
  return table[key] ?? table[key.toLowerCase()] ?? fallback;
}

/**
 * Collapses whitespace and caps by code points, so a multibyte character is
 * never split and one line never carries an unbounded tool dump.
 */
export function boundedText(text: string, maxLength: number = DEFAULT_EVIDENCE_LENGTH): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const points = Array.from(collapsed);
  if (points.length <= maxLength) {
    return collapsed;
  }
  if (maxLength <= 3) {
    return points.slice(0, Math.max(0, maxLength)).join("");
  }
  return `${points.slice(0, maxLength - 3).join("")}...`;
}

export interface EvidenceOptions {
  maxEntries?: number;
  maxLength?: number;
}

/**
 * Bounded, deterministic evidence: keys are sorted, unsupported values become
 * bounded text, and the length cap removes any raw tool output.
 */
export function normalizeEvidence(
  values: Readonly<Record<string, unknown>>,
  options: EvidenceOptions = {},
): Record<string, EvidenceValue> {
  const maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_EVIDENCE_ENTRIES);
  const maxLength = Math.max(1, options.maxLength ?? DEFAULT_EVIDENCE_LENGTH);
  const result: Record<string, EvidenceValue> = {};
  const entries = Object.entries(values)
    .filter(([key, value]) => key.trim() !== "" && value !== undefined)
    .sort(([left], [right]) => compareText(left, right))
    .slice(0, maxEntries);
  for (const [key, value] of entries) {
    result[key] = evidenceValue(value, maxLength);
  }
  return result;
}

function evidenceValue(value: unknown, maxLength: number): EvidenceValue {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  return boundedText(typeof value === "string" ? value : describe(value), maxLength);
}

function describe(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    // Cycles and BigInt cannot be serialized; String is bounded afterwards.
    return String(value);
  }
}

export interface NormalizedFindingInput {
  ruleId: string;
  source: FindingSource;
  severity: Severity;
  category: string;
  title: string;
  message: string;
  location?: RawLocation | undefined;
  evidence?: Readonly<Record<string, unknown>> | undefined;
  recommendation?: string | undefined;
  documentationUrl?: string | undefined;
}

/**
 * Assembles a contract-v1 finding from external data. Optional fields are
 * omitted instead of set to `undefined` (the schema forbids extra keys), and
 * evidence is bounded before it can carry raw tool output.
 */
export function normalizeFinding(input: NormalizedFindingInput): Finding {
  const location = input.location === undefined ? undefined : normalizeLocation(input.location);
  return {
    ruleId: input.ruleId,
    source: input.source,
    severity: input.severity,
    category: input.category,
    title: input.title,
    message: input.message,
    ...(location === undefined ? {} : { location }),
    evidence: normalizeEvidence(input.evidence ?? {}),
    ...(input.recommendation === undefined ? {} : { recommendation: input.recommendation }),
    ...(input.documentationUrl === undefined ? {} : { documentationUrl: input.documentationUrl }),
  };
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}
