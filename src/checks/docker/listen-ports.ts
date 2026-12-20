import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeIgnorePatterns } from "../../core/stack/ignore.js";
import { walk } from "../../core/stack/walk.js";

type TsAst = typeof import("typescript/unstable/ast");

let cachedAst: TsAst | undefined;

/** TypeScript 7 is loaded only when a listen-port scan actually runs. */
async function loadTsAst(): Promise<TsAst> {
  cachedAst ??= await import("typescript/unstable/ast");
  return cachedAst;
}

/** JS/TS source extensions scanned for listen calls. */
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/** A single source file larger than this is skipped with a note. */
export const MAX_LISTEN_SCAN_FILE_BYTES = 2 * 1024 * 1024;

/** Dynamic listen ports kept in the result; the rest are summarized in one note. */
const MAX_DYNAMIC_ENTRIES = 20;

export type ListenPortPattern = "listen" | "listen-object" | "const-resolved";

export interface ListenPort {
  /** 1-65535, exactly as written in the source. */
  port: number;
  /** Root-relative POSIX path. */
  file: string;
  /** 1-based line of the port literal. */
  line: number;
  /** 1-based column of the port literal. */
  column: number;
  /** Which static form proved the port. */
  pattern: ListenPortPattern;
}

export interface ListenDynamicPort {
  file: string;
  line: number;
}

export interface ListenPortScan {
  /** Sorted by file, line, column, then port; duplicates removed. */
  ports: ListenPort[];
  /** Ports that could not be proven static; notes only, never findings. */
  dynamic: ListenDynamicPort[];
  notes: string[];
}

export interface ListenPortScanOptions {
  /** Extra root-relative ignore globs; the defaults always apply. */
  ignore?: readonly string[];
}

interface TokenRecord {
  kind: number;
  text: string;
  value: string;
  start: number;
}

interface PendingIdentifier {
  name: string;
  token: TokenRecord;
}

interface PendingConst {
  name: string;
  port: number;
}

type ListenMode = "none" | "arg" | "object";

type PendingValue =
  | { type: "literal"; token: TokenRecord; port: number; pattern: ListenPortPattern }
  | { type: "identifier"; token: TokenRecord; name: string };

/**
 * Scans non-ignored JS/TS files for statically provable application listen
 * ports using the TypeScript 7 tokenizer. Recognized forms are
 * `x.listen(3000)`, `x.listen({ port: 3000 })` and `x.listen(PORT)` where
 * `const PORT = 3000` is declared in the same file. Anything env-dependent or
 * computed is a dynamic entry (a note), never a port.
 */
export async function scanListenPorts(
  root: string,
  options: ListenPortScanOptions = {},
): Promise<ListenPortScan> {
  const entries = await walk(root, {
    ignore: normalizeIgnorePatterns(options.ignore ?? []),
  });
  const ast = entries.some((entry) => entry.kind === "file" && isSourceFile(entry.path))
    ? await loadTsAst()
    : undefined;
  const ports: ListenPort[] = [];
  const dynamic: ListenDynamicPort[] = [];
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
    if (size > MAX_LISTEN_SCAN_FILE_BYTES) {
      notes.push(`${entry.path} exceeds the ${MAX_LISTEN_SCAN_FILE_BYTES} byte scan limit`);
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
      ports,
      dynamic,
      MAX_DYNAMIC_ENTRIES,
    );
  }

  ports.sort(comparePorts);
  const uniquePorts = dedupePorts(ports);
  const uniqueDynamic = dedupeDynamic(dynamic);
  if (dynamicTotal > uniqueDynamic.length) {
    notes.push(`${dynamicTotal - uniqueDynamic.length} more dynamic listen ports not listed`);
  }
  return { ports: uniquePorts, dynamic: uniqueDynamic, notes };
}

/** True when the file extension is a JS/TS source extension. */
function isSourceFile(relativePath: string): boolean {
  return SOURCE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase());
}

/** JSX files need the JSX language variant so JSX text is not read as code. */
function isJsxFile(relativePath: string): boolean {
  const extension = path.posix.extname(relativePath).toLowerCase();
  return extension === ".tsx" || extension === ".jsx";
}

/**
 * Tokenizes one source and appends its listen ports. Returns the number of
 * dynamic ports seen (including the ones beyond the kept cap).
 */
function scanSource(
  ast: TsAst,
  file: string,
  text: string,
  ports: ListenPort[],
  dynamic: ListenDynamicPort[],
  dynamicCap: number,
): number {
  const scanner = ast.createScanner(
    /* skipTrivia */ true,
    isJsxFile(file) ? ast.LanguageVariant.JSX : ast.LanguageVariant.Standard,
  );
  scanner.setText(text);
  const lineStarts = ast.computeLineStarts(text);
  const window: TokenRecord[] = [];
  const constPorts = new Map<string, number>();
  const pendingIdentifiers: PendingIdentifier[] = [];
  let pendingConst: PendingConst | undefined;
  let pendingValue: PendingValue | undefined;
  let listenMode: ListenMode = "none";
  let objectDepth = 0;
  let awaitingPortValue = false;
  let dynamicSeen = 0;

  const positionOf = (token: TokenRecord): { line: number; column: number } =>
    positionAt(lineStarts, token.start);
  const recordPort = (token: TokenRecord, port: number, pattern: ListenPortPattern): void => {
    const position = positionOf(token);
    ports.push({ port, file, line: position.line, column: position.column, pattern });
  };
  const recordDynamic = (token: TokenRecord): void => {
    dynamicSeen += 1;
    if (dynamic.length < dynamicCap) {
      dynamic.push({ file, line: positionOf(token).line });
    }
  };

  for (let kind = scanner.scan(); kind !== ast.SyntaxKind.EndOfFile; kind = scanner.scan()) {
    const token: TokenRecord = {
      kind,
      text: scanner.getTokenText(),
      value: scanner.getTokenValue(),
      start: scanner.getTokenStart(),
    };

    if (pendingConst !== undefined) {
      if (endsConstInitializer(ast, kind)) {
        constPorts.set(pendingConst.name, pendingConst.port);
      }
      pendingConst = undefined;
    }

    if (pendingValue !== undefined) {
      if (isValueEnd(ast, kind)) {
        if (pendingValue.type === "literal") {
          recordPort(pendingValue.token, pendingValue.port, pendingValue.pattern);
        } else {
          pendingIdentifiers.push({ name: pendingValue.name, token: pendingValue.token });
        }
      } else {
        // The literal is only part of a larger expression (`listen(3000 + x)`).
        recordDynamic(pendingValue.token);
      }
      pendingValue = undefined;
    }

    if (awaitingPortValue) {
      awaitingPortValue = false;
      const port = literalPort(ast, token);
      if (port !== undefined) {
        pendingValue = { type: "literal", token, port, pattern: "listen-object" };
      } else if (kind === ast.SyntaxKind.Identifier) {
        pendingValue = { type: "identifier", token, name: token.value };
      } else {
        recordDynamic(token);
      }
    } else if (listenMode === "arg") {
      const port = literalPort(ast, token);
      if (port !== undefined) {
        pendingValue = { type: "literal", token, port, pattern: "listen" };
        listenMode = "none";
      } else if (kind === ast.SyntaxKind.OpenBraceToken) {
        listenMode = "object";
        objectDepth = 1;
      } else if (kind === ast.SyntaxKind.Identifier) {
        pendingValue = { type: "identifier", token, name: token.value };
        listenMode = "none";
      } else {
        if (kind !== ast.SyntaxKind.OpenParenToken && kind !== ast.SyntaxKind.CloseParenToken) {
          recordDynamic(token);
          listenMode = "none";
        } else if (kind === ast.SyntaxKind.CloseParenToken) {
          listenMode = "none";
        }
      }
    } else if (listenMode === "object") {
      if (kind === ast.SyntaxKind.OpenBraceToken) {
        objectDepth += 1;
      } else if (kind === ast.SyntaxKind.CloseBraceToken) {
        objectDepth -= 1;
        if (objectDepth === 0) {
          listenMode = "none";
        }
      } else if (kind === ast.SyntaxKind.ColonToken && objectDepth === 1) {
        const key = window.at(-1);
        if (key !== undefined && isPortKey(key)) {
          awaitingPortValue = true;
        }
      }
    }

    window.push(token);
    if (window.length > 8) {
      window.shift();
    }

    if (isListenOpen(ast, window)) {
      listenMode = "arg";
      objectDepth = 0;
      awaitingPortValue = false;
    }

    const declaration = matchConstPort(ast, window);
    if (declaration !== undefined) {
      pendingConst = declaration;
    }
  }

  for (const pending of pendingIdentifiers) {
    const port = constPorts.get(pending.name);
    if (port === undefined) {
      recordDynamic(pending.token);
    } else {
      recordPort(pending.token, port, "const-resolved");
    }
  }
  return dynamicSeen;
}

/** `.listen(` / `?.listen?.(` opens a listen argument list. */
function isListenOpen(ast: TsAst, window: readonly TokenRecord[]): boolean {
  const tail = window.slice(-4);
  if (tail.length < 3) {
    return false;
  }
  const [open, listen, dot] = [tail.at(-1), tail.at(-2), tail.at(-3)];
  return (
    open?.kind === ast.SyntaxKind.OpenParenToken &&
    listen?.kind === ast.SyntaxKind.Identifier &&
    listen.text === "listen" &&
    dot !== undefined &&
    (dot.kind === ast.SyntaxKind.DotToken || dot.kind === ast.SyntaxKind.QuestionDotToken)
  );
}

/** A numeric literal is provable; a numeric string literal is accepted too. */
function literalPort(ast: TsAst, token: TokenRecord): number | undefined {
  let value: number | undefined;
  if (token.kind === ast.SyntaxKind.NumericLiteral) {
    value = Number(token.text.replaceAll("_", ""));
  } else if (token.kind === ast.SyntaxKind.StringLiteral) {
    value = /^\d+$/.test(token.value) ? Number(token.value) : undefined;
  }
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 65535
    ? value
    : undefined;
}

function isPortKey(token: TokenRecord): boolean {
  return token.text === "port" || token.value === "port";
}

/** `const NAME = 3000` at statement level, pending confirmation of its end. */
function matchConstPort(ast: TsAst, window: readonly TokenRecord[]): PendingConst | undefined {
  const value = window.at(-1);
  const equals = window.at(-2);
  const name = window.at(-3);
  const keyword = window.at(-4);
  const before = window.at(-5);
  if (
    keyword?.kind !== ast.SyntaxKind.ConstKeyword ||
    name?.kind !== ast.SyntaxKind.Identifier ||
    equals?.kind !== ast.SyntaxKind.EqualsToken ||
    value === undefined
  ) {
    return undefined;
  }
  const port = literalPort(ast, value);
  if (port === undefined) {
    return undefined;
  }
  if (
    before !== undefined &&
    before.kind !== ast.SyntaxKind.SemicolonToken &&
    before.kind !== ast.SyntaxKind.CloseBraceToken &&
    before.kind !== ast.SyntaxKind.OpenBraceToken &&
    before.kind !== ast.SyntaxKind.ExportKeyword
  ) {
    return undefined;
  }
  return { name: name.value, port };
}

/**
 * A token that can follow a complete numeric initializer: a terminator, the
 * next statement (automatic semicolon insertion) or a type assertion. Anything
 * else means the initializer continues (`3000 + offset`) and is not provable.
 */
function endsConstInitializer(ast: TsAst, kind: number): boolean {
  const { SyntaxKind } = ast;
  return (
    kind === SyntaxKind.EndOfFile ||
    kind === SyntaxKind.CommaToken ||
    kind === SyntaxKind.SemicolonToken ||
    kind === SyntaxKind.CloseBraceToken ||
    kind === SyntaxKind.CloseParenToken ||
    kind === SyntaxKind.AsKeyword ||
    kind === SyntaxKind.Identifier ||
    kind === SyntaxKind.ExportKeyword ||
    kind === SyntaxKind.ConstKeyword
  );
}

/** A token that can follow a complete port value: a separator or a type assertion. */
function isValueEnd(ast: TsAst, kind: number): boolean {
  const { SyntaxKind } = ast;
  return (
    kind === SyntaxKind.CommaToken ||
    kind === SyntaxKind.CloseParenToken ||
    kind === SyntaxKind.CloseBraceToken ||
    kind === SyntaxKind.SemicolonToken ||
    kind === SyntaxKind.AsKeyword ||
    kind === SyntaxKind.Identifier
  );
}

/** 1-based line and column of a character offset. */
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

function dedupePorts(ports: readonly ListenPort[]): ListenPort[] {
  const seen = new Set<string>();
  const unique: ListenPort[] = [];
  for (const port of ports) {
    const id = `${port.file}:${port.line}:${port.column}:${port.port}`;
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(port);
    }
  }
  return unique;
}

function dedupeDynamic(entries: readonly ListenDynamicPort[]): ListenDynamicPort[] {
  const seen = new Set<string>();
  const unique: ListenDynamicPort[] = [];
  for (const entry of entries) {
    const id = `${entry.file}:${entry.line}`;
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(entry);
    }
  }
  return unique.sort((left, right) => compare(left.file, right.file) || left.line - right.line);
}

function comparePorts(left: ListenPort, right: ListenPort): number {
  return (
    compare(left.file, right.file) ||
    left.line - right.line ||
    left.column - right.column ||
    left.port - right.port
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
