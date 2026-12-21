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
 * Parses the JSONL stream. An empty stream is a clean run (actionlint prints
 * nothing when it finds no problem); a malformed line or record is a typed
 * error, never a silent pass.
 */
export function parseActionlintOutput(stdout: string): ActionlintParseResult {
  const text = stdout.trim();
  if (text === "") {
    return { ok: true, issues: [] };
  }

  const issues: ActionlintIssue[] = [];
  const lines = text.split(/\r?\n/);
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
    if (!isRecord(record)) {
      return invalid(`actionlint's line ${index + 1} is not a JSON object`);
    }
    const message = textValue(record.message);
    if (message === undefined) {
      return invalid(`actionlint's line ${index + 1} has no message`);
    }
    const file = textValue(record.filepath);
    if (file === undefined) {
      return invalid(`actionlint's line ${index + 1} has no filepath`);
    }
    const lineNumber = positiveInteger(record.line);
    const column = positiveInteger(record.column);
    const kind = textValue(record.kind);
    issues.push({
      message,
      file,
      ...(lineNumber === undefined ? {} : { line: lineNumber }),
      ...(column === undefined ? {} : { column }),
      ...(kind === undefined ? {} : { kind }),
    });
  }

  return { ok: true, issues };
}

function invalid(message: string): ActionlintParseResult {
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
