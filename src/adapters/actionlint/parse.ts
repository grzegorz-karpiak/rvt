/**
 * Normalization of actionlint's JSON format (`-format '{{json .}}'`): one JSON
 * record per line, each an error actionlint found in a workflow file. Nothing
 * in the output is trusted: every record is validated and only the fields a
 * finding needs are copied out. The `snippet` field is deliberately not read.
 */

/** One actionlint error, reduced to what a finding needs. */
export interface ActionlintIssue {
  message: string;
  /** Workflow file as reported, relative to the project root. */
  file: string;
  /** 1-based line; actionlint already reports 1-based positions. */
  line?: number;
  /** 1-based column. */
  column?: number;
  /** actionlint's error kind, for example "syntax-check" or "expression". */
  kind?: string;
}

export type ActionlintParseResult =
  | { ok: true; issues: ActionlintIssue[] }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

const HINT = "Run actionlint -format '{{json .}}' by hand in the project to see its output.";

/**
 * Parses actionlint JSON output. Real actionlint emits `-format '{{json .}}'` as
 * a single JSON array; some recorded fixtures use JSONL (one object per line).
 * An empty stream is a clean run. A malformed record is a typed error, never a
 * silent pass.
 */
export function parseActionlintOutput(stdout: string): ActionlintParseResult {
  const text = stdout.trim();
  if (text === "") {
    return { ok: true, issues: [] };
  }

  const whole = parseWhole(text);
  if (whole !== undefined) {
    return whole;
  }

  return parseJsonLines(text);
}

/** Parses the whole stream as one JSON value (array or single object). */
function parseWhole(text: string): ActionlintParseResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (Array.isArray(value)) {
    return parseRecords(value, (index) => `actionlint's item ${index + 1}`);
  }
  if (isRecord(value)) {
    return parseRecords([value], () => "actionlint's output");
  }
  return invalid("actionlint's output is not a JSON array or object");
}

function parseJsonLines(text: string): ActionlintParseResult {
  const lines = text.split(/\r?\n/);
  const issues: ActionlintIssue[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return invalid(`actionlint's line ${index + 1} is not valid JSON`);
    }
    const parsed = parseRecord(record, `actionlint's line ${index + 1}`);
    if (!parsed.ok) {
      return parsed;
    }
    issues.push(parsed.issue);
  }
  return { ok: true, issues };
}

function parseRecords(
  records: readonly unknown[],
  label: (index: number) => string,
): ActionlintParseResult {
  const issues: ActionlintIssue[] = [];
  for (const [index, record] of records.entries()) {
    const parsed = parseRecord(record, label(index));
    if (!parsed.ok) {
      return parsed;
    }
    issues.push(parsed.issue);
  }
  return { ok: true, issues };
}

type ActionlintRecordResult =
  | { ok: true; issue: ActionlintIssue }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

function parseRecord(record: unknown, label: string): ActionlintRecordResult {
  if (!isRecord(record)) {
    return invalid(`${label} is not a JSON object`);
  }
  const message = textValue(record.message);
  if (message === undefined) {
    return invalid(`${label} has no message`);
  }
  const file = textValue(record.filepath);
  if (file === undefined) {
    return invalid(`${label} has no filepath`);
  }
  const lineNumber = positiveInteger(record.line);
  const column = positiveInteger(record.column);
  const kind = textValue(record.kind);
  return {
    ok: true,
    issue: {
      message,
      file,
      ...(lineNumber === undefined ? {} : { line: lineNumber }),
      ...(column === undefined ? {} : { column }),
      ...(kind === undefined ? {} : { kind }),
    },
  };
}

function invalid(message: string): {
  ok: false;
  code: "RVT_PARSE_ERROR";
  message: string;
  hint: string;
} {
  return { ok: false, code: "RVT_PARSE_ERROR", message, hint: HINT };
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
