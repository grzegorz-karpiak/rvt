/**
 * Normalization of zizmor's JSON v1 output (`--format=json-v1`): a JSON array
 * of findings. Nothing in the output is trusted: every entry is validated and
 * only the fields a finding needs are copied out. Code excerpts (`feature`,
 * `comments`) are deliberately not read.
 */
import { toOneBased } from "../../core/result/normalize.js";

/** One zizmor finding reduced to what a contract finding needs. */
export interface ZizmorIssue {
  /** Native audit id, e.g. "artipacked". */
  audit: string;
  description: string;
  /** Audit documentation URL, when zizmor prints one. */
  url?: string;
  /** Raw severity from determinations, e.g. "High". */
  severity: string;
  /** Raw confidence from determinations, e.g. "Medium". */
  confidence?: string;
  /** Workflow path as reported, relative to the run directory and without "./". */
  file?: string;
  /** 1-based line; zizmor's rows are 0-based. */
  line?: number;
  /** 1-based column. */
  column?: number;
  /** zizmor's annotation for the location, when it has one. */
  message?: string;
}

export type ZizmorParseResult =
  | { ok: true; issues: ZizmorIssue[] }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

const HINT = "Run zizmor --format=json-v1 . by hand in the project to see its output.";

/**
 * Parses the JSON v1 document. An empty output is an error: in JSON mode
 * zizmor always prints the document (`[]` when it has no findings), so silence
 * is an operational problem, never a pass. Only `Primary` locations become
 * findings; `Related`/`Hidden` ones repeat context the primary already carries.
 */
export function parseZizmorOutput(stdout: string): ZizmorParseResult {
  const text = stdout.trim();
  if (text === "") {
    return invalid("zizmor produced no JSON output");
  }

  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return invalid("zizmor's output is not valid JSON");
  }
  if (!Array.isArray(document)) {
    return invalid("zizmor's output is not a JSON array of findings");
  }

  const issues: ZizmorIssue[] = [];
  for (const [index, entry] of document.entries()) {
    if (!isRecord(entry)) {
      return invalid(`zizmor's finding ${index + 1} is not a JSON object`);
    }
    const audit = textValue(entry.ident);
    if (audit === undefined) {
      return invalid(`zizmor's finding ${index + 1} has no audit id`);
    }
    const determinations = isRecord(entry.determinations) ? entry.determinations : undefined;
    const severity = textValue(determinations?.severity);
    if (severity === undefined) {
      return invalid(`zizmor's finding ${index + 1} has no severity`);
    }
    const confidence = textValue(determinations?.confidence);
    const description = textValue(entry.desc) ?? audit;
    const url = textValue(entry.url);
    const base = {
      audit,
      description,
      severity,
      ...(url === undefined ? {} : { url }),
      ...(confidence === undefined ? {} : { confidence }),
    };

    const locations = Array.isArray(entry.locations) ? entry.locations : [];
    const primaries = locations.filter(isPrimaryLocation);
    if (primaries.length === 0) {
      // The audit still happened; dropping it would hide a real finding.
      issues.push(base);
      continue;
    }
    for (const location of primaries) {
      issues.push({ ...base, ...locationFields(location) });
    }
  }

  return { ok: true, issues };
}

function invalid(message: string): ZizmorParseResult {
  return { ok: false, code: "RVT_PARSE_ERROR", message, hint: HINT };
}

function isPrimaryLocation(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value.symbolic)) {
    return false;
  }
  return value.symbolic.kind === "Primary";
}

/** Copies the path and 0-based position of one location, normalized to 1-based. */
function locationFields(location: Record<string, unknown>): Partial<ZizmorIssue> {
  const symbolic = isRecord(location.symbolic) ? location.symbolic : undefined;
  const concrete = isRecord(location.concrete) ? location.concrete : undefined;
  const position = isRecord(concrete?.location) ? concrete.location : undefined;
  const start = isRecord(position?.start_point) ? position.start_point : undefined;

  const file = localPath(symbolic?.key);
  const row = integer(start?.row) ?? integer(position?.given_line);
  const line = row === undefined ? undefined : toOneBased(row);
  const column = toOneBased(integer(start?.column) ?? -1);
  const message = textValue(symbolic?.annotation);

  return {
    ...(file === undefined ? {} : { file }),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(message === undefined ? {} : { message }),
  };
}

/** The local workflow path zizmor recorded, without a leading "./". */
function localPath(key: unknown): string | undefined {
  if (!isRecord(key) || !isRecord(key.Local)) {
    return undefined;
  }
  const path = textValue(key.Local.verbatim_path);
  return path?.replace(/^\.\//, "");
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
