import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeIgnorePatterns } from "../../core/stack/ignore.js";
import { walk } from "../../core/stack/walk.js";

type TsAst = typeof import("typescript/unstable/ast");

let cachedAst: TsAst | undefined;

/** TypeScript 7 is loaded only when an environment scan actually runs. */
async function loadTsAst(): Promise<TsAst> {
  cachedAst ??= await import("typescript/unstable/ast");
  return cachedAst;
}

/** JS/TS source extensions scanned for environment references. */
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/** A single source file larger than this is skipped with a note. */
export const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;

/** Dynamic accesses kept in the result; the rest are summarized in one note. */
const MAX_DYNAMIC_ENTRIES = 20;

export type EnvReferenceKind = "process.env" | "import.meta.env";

export interface EnvReference {
  /** Variable name exactly as written in the source. */
  name: string;
  /** Root-relative POSIX path. */
  file: string;
  /** 1-based line of the name token. */
  line: number;
  /** 1-based column of the name token. */
  column: number;
  kind: EnvReferenceKind;
}

export interface EnvDynamicAccess {
  file: string;
  line: number;
}

export interface EnvScanResult {
  /** Sorted by file, line, column, then name. */
  references: EnvReference[];
  /** `process.env[key]`-style accesses; notes only, never findings. */
  dynamic: EnvDynamicAccess[];
  notes: string[];
}

export interface EnvScanOptions {
  /** Extra root-relative ignore globs; the defaults always apply. */
  ignore?: readonly string[];
}

interface TokenRecord {
  kind: number;
  text: string;
  value: string;
  start: number;
}

interface PendingBracket {
  kind: EnvReferenceKind;
  depth: number;
  parts: TokenRecord[];
}

/**
 * Scans non-ignored JS/TS files for static environment references using the
 * TypeScript 7 tokenizer (the only source-level API it exposes). Comments,
 * strings and template literals are tokenized correctly; a dynamic access is
 * recorded as a note-shaped entry, never as a reference.
 */
export async function scanEnvReferences(
  root: string,
  options: EnvScanOptions = {},
): Promise<EnvScanResult> {
  const entries = await walk(root, {
    ignore: normalizeIgnorePatterns(options.ignore ?? []),
  });
  const ast = entries.some((entry) => entry.kind === "file" && isSourceFile(entry.path))
    ? await loadTsAst()
    : undefined;
  const references: EnvReference[] = [];
  const dynamic: EnvDynamicAccess[] = [];
  let dynamicTotal = 0;
  const notes: string[] = [];

  for (const entry of entries) {
    if (entry.kind !== "file" || !isSourceFile(entry.path)) {
      continue;
    }
    const absolute = path.resolve(root, entry.path);
    let size: number;
    try {
      size = (await stat(absolute)).size;
    } catch (error) {
      notes.push(`cannot read ${entry.path} (${nodeErrorCode(error) ?? "unknown error"})`);
      continue;
    }
    if (size > MAX_SCAN_FILE_BYTES) {
      notes.push(`${entry.path} exceeds the ${MAX_SCAN_FILE_BYTES} byte scan limit`);
      continue;
    }
    let text: string;
    try {
      text = await readFile(absolute, "utf8");
    } catch (error) {
      notes.push(`cannot read ${entry.path} (${nodeErrorCode(error) ?? "unknown error"})`);
      continue;
    }
    dynamicTotal += scanSource(
      ast ?? (await loadTsAst()),
      entry.path,
      text,
      references,
      dynamic,
      MAX_DYNAMIC_ENTRIES,
    );
  }

  references.sort(compareReferences);
  const uniqueDynamic = dedupeDynamic(dynamic);
  if (dynamicTotal > uniqueDynamic.length) {
    notes.push(
      `${dynamicTotal - uniqueDynamic.length} more dynamic environment accesses not listed`,
    );
  }
  return { references, dynamic: uniqueDynamic, notes };
}

/** True when the file extension is a JS/TS source extension. */
export function isSourceFile(relativePath: string): boolean {
  return SOURCE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase());
}

/** JSX files need the JSX language variant so JSX text is not read as code. */
function isJsxFile(relativePath: string): boolean {
  const extension = path.posix.extname(relativePath).toLowerCase();
  return extension === ".tsx" || extension === ".jsx";
}

/**
 * Tokenizes one source and appends its references. Returns the number of
 * dynamic accesses seen (including the ones beyond the kept cap).
 */
function scanSource(
  ast: TsAst,
  file: string,
  text: string,
  references: EnvReference[],
  dynamic: EnvDynamicAccess[],
  dynamicCap: number,
): number {
  const scanner = ast.createScanner(
    /* skipTrivia */ true,
    isJsxFile(file) ? ast.LanguageVariant.JSX : ast.LanguageVariant.Standard,
  );
  scanner.setText(text);
  const lineStarts = ast.computeLineStarts(text);
  const window: TokenRecord[] = [];
  let pending: PendingBracket | undefined;
  let dynamicSeen = 0;

  const record = (kind: EnvReferenceKind, token: TokenRecord): void => {
    const position = positionAt(lineStarts, token.start);
    references.push({
      name: token.value,
      file,
      line: position.line,
      column: position.column,
      kind,
    });
  };
  const recordDynamic = (token: TokenRecord): void => {
    dynamicSeen += 1;
    if (dynamic.length < dynamicCap) {
      dynamic.push({ file, line: positionAt(lineStarts, token.start).line });
    }
  };

  for (let kind = scanner.scan(); kind !== ast.SyntaxKind.EndOfFile; kind = scanner.scan()) {
    const token: TokenRecord = {
      kind,
      text: scanner.getTokenText(),
      value: scanner.getTokenValue(),
      start: scanner.getTokenStart(),
    };
    window.push(token);
    if (window.length > 8) {
      window.shift();
    }

    if (pending !== undefined) {
      if (kind === ast.SyntaxKind.OpenBracketToken) {
        pending.depth += 1;
      } else if (kind === ast.SyntaxKind.CloseBracketToken) {
        pending.depth -= 1;
        if (pending.depth === 0) {
          resolveBracket(ast, file, pending, references, recordDynamic, lineStarts);
          pending = undefined;
        }
      } else if (pending.depth === 1) {
        pending.parts.push(token);
      }
    }

    const bracket = matchEnvBracket(ast, window);
    if (bracket !== undefined && pending === undefined) {
      pending = { kind: bracket, depth: 1, parts: [] };
    }
    const staticName = matchStaticName(ast, window);
    if (staticName !== undefined) {
      record(staticName.kind, staticName.token);
    }
  }
  return dynamicSeen;
}

interface StaticNameMatch {
  kind: EnvReferenceKind;
  token: TokenRecord;
}

/** `process.env.NAME` / `import.meta.env.NAME`, including `?.` forms. */
function matchStaticName(ast: TsAst, window: readonly TokenRecord[]): StaticNameMatch | undefined {
  const tail = window.slice(-8);
  const last = tail.at(-1);
  if (last === undefined || !isPropertyName(last)) {
    return undefined;
  }
  const processForm = tail.slice(-5);
  if (
    processForm.length === 5 &&
    isIdentifier(ast, processForm[0], "process") &&
    isDot(ast, processForm[1]) &&
    isIdentifier(ast, processForm[2], "env") &&
    isDot(ast, processForm[3])
  ) {
    const before = tail.at(-6);
    if (before !== undefined && isDot(ast, before)) {
      return undefined;
    }
    return { kind: "process.env", token: last };
  }
  const importForm = tail.slice(-7);
  if (
    importForm.length === 7 &&
    importForm[0]?.kind === ast.SyntaxKind.ImportKeyword &&
    isDot(ast, importForm[1]) &&
    isIdentifier(ast, importForm[2], "meta") &&
    isDot(ast, importForm[3]) &&
    isIdentifier(ast, importForm[4], "env") &&
    isDot(ast, importForm[5])
  ) {
    return { kind: "import.meta.env", token: last };
  }
  return undefined;
}

/** Detects the opening of `process.env[` / `import.meta.env[`. */
function matchEnvBracket(ast: TsAst, window: readonly TokenRecord[]): EnvReferenceKind | undefined {
  const last = window.at(-1);
  if (last === undefined || last.kind !== ast.SyntaxKind.OpenBracketToken) {
    return undefined;
  }
  const before = window.slice(0, -1);
  const processForm = before.slice(-3);
  if (
    processForm.length === 3 &&
    isIdentifier(ast, processForm[0], "process") &&
    isDot(ast, processForm[1]) &&
    isIdentifier(ast, processForm[2], "env")
  ) {
    const prior = before.at(-4);
    return prior !== undefined && isDot(ast, prior) ? undefined : "process.env";
  }
  const importForm = before.slice(-5);
  if (
    importForm.length === 5 &&
    importForm[0]?.kind === ast.SyntaxKind.ImportKeyword &&
    isDot(ast, importForm[1]) &&
    isIdentifier(ast, importForm[2], "meta") &&
    isDot(ast, importForm[3]) &&
    isIdentifier(ast, importForm[4], "env")
  ) {
    return "import.meta.env";
  }
  return undefined;
}

function resolveBracket(
  ast: TsAst,
  file: string,
  pending: PendingBracket,
  references: EnvReference[],
  recordDynamic: (token: TokenRecord) => void,
  lineStarts: readonly number[],
): void {
  const first = pending.parts[0];
  if (first === undefined) {
    return;
  }
  const isStatic =
    pending.parts.length === 1 &&
    (first.kind === ast.SyntaxKind.StringLiteral ||
      first.kind === ast.SyntaxKind.NoSubstitutionTemplateLiteral);
  if (isStatic) {
    const position = positionAt(lineStarts, first.start);
    references.push({
      name: first.value,
      file,
      line: position.line,
      column: position.column,
      kind: pending.kind,
    });
  } else {
    recordDynamic(first);
  }
}

function isIdentifier(ast: TsAst, token: TokenRecord | undefined, text: string): boolean {
  return token !== undefined && token.kind === ast.SyntaxKind.Identifier && token.text === text;
}

/** Any identifier-like property name, including reserved words after a dot. */
function isPropertyName(token: TokenRecord): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(token.text);
}

function isDot(ast: TsAst, token: TokenRecord | undefined): boolean {
  return (
    token !== undefined &&
    (token.kind === ast.SyntaxKind.DotToken || token.kind === ast.SyntaxKind.QuestionDotToken)
  );
}

/** 1-based line and column of a byte-independent character offset. */
function positionAt(
  lineStarts: readonly number[],
  position: number,
): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const start = lineStarts[middle];
    if (start !== undefined && start <= position) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const lineStart = lineStarts[low] ?? 0;
  return { line: low + 1, column: position - lineStart + 1 };
}

function dedupeDynamic(entries: readonly EnvDynamicAccess[]): EnvDynamicAccess[] {
  const seen = new Set<string>();
  const unique: EnvDynamicAccess[] = [];
  for (const entry of entries) {
    const id = `${entry.file}:${entry.line}`;
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(entry);
    }
  }
  return unique.sort((left, right) => compare(left.file, right.file) || left.line - right.line);
}

function compareReferences(left: EnvReference, right: EnvReference): number {
  return (
    compare(left.file, right.file) ||
    left.line - right.line ||
    left.column - right.column ||
    compare(left.name, right.name)
  );
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
