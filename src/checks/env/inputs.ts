import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isMap, isNode, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

/** The only environment file RVT ever reads. */
export const ENV_EXAMPLE_FILE = ".env.example";

/** A single input file larger than this is skipped with a note. */
export const MAX_INPUT_FILE_BYTES = 2 * 1024 * 1024;

/** Notes are bounded so a broken repository never floods the report. */
const MAX_NOTES = 50;

export interface EnvExampleNames {
  present: boolean;
  /** Sorted, unique variable names; values are never kept. */
  names: string[];
}

export interface ComposeEnvKey {
  service: string;
  key: string;
  composeFile: string;
  /** 1-based line of the key in the Compose file. */
  line?: number;
}

export interface ComposeEnvFileRef {
  service: string;
  /** File name only; the file is never opened. */
  file: string;
  composeFile: string;
  line?: number;
}

export interface ComposeEnvInputs {
  keys: ComposeEnvKey[];
  envFiles: ComposeEnvFileRef[];
  notes: string[];
}

/**
 * Reads `.env.example` at the project root and returns its variable names.
 * Values are discarded immediately and never stored or returned.
 */
export async function readEnvExampleNames(root: string): Promise<EnvExampleNames> {
  const file = path.join(root, ENV_EXAMPLE_FILE);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return { present: false, names: [] };
  }
  if (size > MAX_INPUT_FILE_BYTES) {
    return { present: true, names: [] };
  }
  const content = await readFile(file, "utf8");
  return { present: true, names: parseEnvExampleNames(content) };
}

/**
 * Parses variable names from `.env.example` content: one name per line, an
 * optional `export ` prefix, comments and blank lines skipped. Values after
 * `=` are never inspected beyond being ignored.
 */
export function parseEnvExampleNames(content: string): string[] {
  const names = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length) : line;
    const key = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|$)/.exec(withoutExport.trim())?.[1];
    if (key !== undefined) {
      names.add(key);
    }
  }
  return [...names].sort(compare);
}

/** Reads and parses every discovered Compose file. Values are never returned. */
export async function readComposeEnvKeys(
  root: string,
  composeFiles: readonly string[],
): Promise<ComposeEnvInputs> {
  const keys: ComposeEnvKey[] = [];
  const envFiles: ComposeEnvFileRef[] = [];
  const notes: string[] = [];

  for (const composeFile of composeFiles) {
    const absolute = path.resolve(root, composeFile);
    let content: string;
    try {
      const size = (await stat(absolute)).size;
      if (size > MAX_INPUT_FILE_BYTES) {
        notes.push(`${composeFile} exceeds the ${MAX_INPUT_FILE_BYTES} byte input limit`);
        continue;
      }
      content = await readFile(absolute, "utf8");
    } catch (error) {
      notes.push(`cannot read ${composeFile} (${nodeErrorCode(error) ?? "unknown error"})`);
      continue;
    }
    const parsed = parseComposeEnvKeys(content, composeFile);
    keys.push(...parsed.keys);
    envFiles.push(...parsed.envFiles);
    notes.push(...parsed.notes);
  }

  const uniqueKeys = dedupe(
    keys,
    (entry) => `${entry.composeFile}\u0000${entry.service}\u0000${entry.key}`,
  ).sort(
    (left, right) =>
      compare(left.composeFile, right.composeFile) ||
      compare(left.service, right.service) ||
      compare(left.key, right.key),
  );
  const uniqueEnvFiles = dedupe(
    envFiles,
    (entry) => `${entry.composeFile}\u0000${entry.service}\u0000${entry.file}`,
  ).sort(
    (left, right) =>
      compare(left.composeFile, right.composeFile) ||
      compare(left.service, right.service) ||
      compare(left.file, right.file),
  );

  return {
    keys: uniqueKeys,
    envFiles: uniqueEnvFiles,
    notes: [...new Set(notes)].slice(0, MAX_NOTES),
  };
}

/**
 * Extracts environment key names and `env_file` references from one Compose
 * document. Only names are kept: map/list values are read to find the key and
 * then dropped, and referenced env files are never opened.
 */
export function parseComposeEnvKeys(content: string, composeFile: string): ComposeEnvInputs {
  const lineCounter = new LineCounter();
  const document = parseDocument(content, { lineCounter });
  const keys: ComposeEnvKey[] = [];
  const envFiles: ComposeEnvFileRef[] = [];
  const notes: string[] = [];

  if (document.errors.length > 0) {
    const line = document.errors[0]?.linePos?.[0]?.line ?? 1;
    // The parser's own message can quote source text; only the position is kept.
    notes.push(`${composeFile}: invalid YAML (line ${line})`);
    return { keys, envFiles, notes };
  }
  const root = document.contents;
  if (!isMap(root)) {
    return { keys, envFiles, notes };
  }
  const services = root.get("services", true);
  if (!isMap(services)) {
    return { keys, envFiles, notes };
  }

  const lineOf = (
    range: readonly [number, number, number] | null | undefined,
  ): number | undefined =>
    range === undefined || range === null ? undefined : lineCounter.linePos(range[0]).line;
  const rangeOf = (node: unknown): readonly [number, number, number] | null | undefined =>
    isNode(node) ? node.range : undefined;

  for (const servicePair of services.items) {
    const service = scalarText(servicePair.key);
    if (service === undefined || !isMap(servicePair.value)) {
      continue;
    }
    const environment = servicePair.value.get("environment", true);
    if (isMap(environment)) {
      for (const pair of environment.items) {
        const key = scalarText(pair.key);
        if (key !== undefined) {
          keys.push(keyEntry(service, key, composeFile, lineOf(rangeOf(pair.key))));
        }
      }
    } else if (isSeq(environment)) {
      for (const item of environment.items) {
        const text = scalarText(item);
        if (text === undefined) {
          notes.push(`${composeFile}: service "${service}" has a non-scalar environment entry`);
          continue;
        }
        const equals = text.indexOf("=");
        const key = (equals === -1 ? text : text.slice(0, equals)).trim();
        if (key !== "") {
          keys.push(keyEntry(service, key, composeFile, lineOf(rangeOf(item))));
        }
      }
    }

    const envFile = servicePair.value.get("env_file", true);
    for (const entry of isSeq(envFile) ? envFile.items : [envFile]) {
      const value = isMap(entry) ? scalarText(entry.get("path", true)) : scalarText(entry);
      if (value === undefined) {
        continue;
      }
      const line = lineOf(rangeOf(entry));
      envFiles.push({
        service,
        file: path.basename(value),
        composeFile,
        ...(line === undefined ? {} : { line }),
      });
    }
  }

  return { keys, envFiles, notes };
}

function keyEntry(
  service: string,
  key: string,
  composeFile: string,
  line: number | undefined,
): ComposeEnvKey {
  return { service, key, composeFile, ...(line === undefined ? {} : { line }) };
}

function scalarText(node: unknown): string | undefined {
  if (!isScalar(node)) {
    return undefined;
  }
  const value: unknown = node.value;
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function dedupe<T>(items: readonly T[], id: (item: T) => string): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const key = id(item);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique;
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
