/**
 * Normalization of Knip's JSON reporter output. Knip groups issues by file and
 * expresses every issue type as a list whose entries differ per type (a bare
 * symbol, a dependency name, a file name, ...). Nothing in the report is
 * trusted: each entry is validated and only well-formed data survives.
 */

/** One issue as Knip reported it, flattened to what a finding needs. */
export interface KnipIssue {
  /** Issue type as Knip names it: "files", "unlisted", "exports", ... */
  issueType: string;
  /** File the issue belongs to, as reported. */
  file: string;
  /** Reportable name: dependency, export, binary, unused file, ... */
  name?: string;
  /** 1-based line; Knip already reports 1-based positions. */
  line?: number;
  /** 1-based column; Knip already reports 1-based positions. */
  column?: number;
  /** Parent key when one issue type is grouped (for example an enum name). */
  parent?: string;
}

export type KnipParseResult =
  | { ok: true; issues: KnipIssue[] }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

const HINT = "Run knip --reporter json by hand in the project to see its output.";

/**
 * Parses Knip 5 and 6 report documents. Knip 5 lists unused files at the top
 * level while Knip 6 repeats them inside an issue group; everything else is
 * shared: an `issues` array of per-file groups. A structurally invalid report
 * is a typed error, never an empty pass.
 */
export function parseKnipReport(stdout: string): KnipParseResult {
  const text = stdout.trim();
  if (text === "") {
    return { ok: false, code: "RVT_PARSE_ERROR", message: "Knip produced no output", hint: HINT };
  }

  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `Knip produced invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      hint: HINT,
    };
  }

  if (!isRecord(document)) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: "Knip's JSON report is not an object",
      hint: HINT,
    };
  }

  const issues: KnipIssue[] = [];

  // Knip 5: the unused-file list lives at the top level.
  if (document.files !== undefined) {
    if (!Array.isArray(document.files)) {
      return invalid("Knip's files field is not an array");
    }
    for (const entry of document.files) {
      if (typeof entry !== "string" || entry.trim() === "") {
        return invalid("Knip's files field contains a non-file entry");
      }
      issues.push({ issueType: "files", file: entry, name: entry });
    }
  }

  const groups = document.issues;
  if (groups !== undefined && !Array.isArray(groups)) {
    return invalid("Knip's issues field is not an array");
  }
  if (groups === undefined && document.files === undefined) {
    return invalid("Knip's JSON report has neither issues nor files");
  }

  for (const group of groups ?? []) {
    if (!isRecord(group) || typeof group.file !== "string" || group.file.trim() === "") {
      return invalid("Knip's issues field contains an entry without a file");
    }
    for (const [issueType, value] of Object.entries(group)) {
      if (issueType === "file") {
        continue;
      }
      collectEntries(issueType, group.file, value, undefined, issues);
    }
  }

  return { ok: true, issues };
}

function invalid(message: string): KnipParseResult {
  return { ok: false, code: "RVT_PARSE_ERROR", message, hint: HINT };
}

/**
 * Flattens one issue type. Values are lists of entries; a grouped value (an
 * object) is walked one level deeper so entries keep their parent key.
 */
function collectEntries(
  issueType: string,
  file: string,
  value: unknown,
  parent: string | undefined,
  out: KnipIssue[],
): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const issue = toIssue(issueType, file, entry, parent);
      if (issue !== undefined) {
        out.push(issue);
      }
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      collectEntries(issueType, file, nested, key, out);
    }
  }
}

function toIssue(
  issueType: string,
  file: string,
  entry: unknown,
  parent: string | undefined,
): KnipIssue | undefined {
  if (typeof entry === "string") {
    return entry.trim() === ""
      ? undefined
      : { issueType, file, name: entry, ...(parent === undefined ? {} : { parent }) };
  }
  if (!isRecord(entry)) {
    return undefined;
  }

  const name = firstText(entry.name, entry.symbol);
  const line = positiveInteger(entry.line);
  const column = positiveInteger(entry.col) ?? positiveInteger(entry.column);
  const entryFile = firstText(entry.file, entry.filePath);
  return {
    issueType,
    file: entryFile ?? file,
    ...(name === undefined ? {} : { name }),
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(parent === undefined ? {} : { parent }),
  };
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  return undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
