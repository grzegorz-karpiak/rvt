import type { Document, YAMLMap } from "yaml";
import { isAlias, isMap, isNode, isScalar, isSeq, LineCounter, parseDocument } from "yaml";

/** More services than this is not a project RVT wants to inspect. */
export const MAX_COMPOSE_SERVICES = 1_000;

/** Notes are bounded so a broken repository never floods the report. */
export const MAX_COMPOSE_NOTES = 50;

/** Alias/merge chains deeper than this are dropped instead of followed. */
const MAX_MERGE_DEPTH = 10;

export interface ComposePort {
  /** Container port. */
  target: number;
  /** Host port; absent for the short form without a published port. */
  published?: number;
  protocol: string;
  line?: number;
}

export interface ComposeBuild {
  /** Build context as written; absent when the Compose file omits it. */
  context?: string;
  /** Dockerfile as written; the default `Dockerfile` is resolved by the rule. */
  dockerfile?: string;
  line?: number;
}

export interface ComposeHealthcheck {
  form: "exec" | "shell";
  test: string[];
  disabled: boolean;
  line?: number;
}

export interface ComposeService {
  name: string;
  build?: ComposeBuild;
  ports: ComposePort[];
  dependsOn: string[];
  /** Paths exactly as written; the referenced files are never opened. */
  envFiles: string[];
  healthcheck?: ComposeHealthcheck;
  line?: number;
}

export interface ComposeModel {
  file: string;
  /** Sorted by name for a deterministic model. */
  services: ComposeService[];
  notes: string[];
}

interface MapEntry {
  key: string;
  value: unknown;
}

/**
 * Parses one Compose document into a deterministic service model. It never
 * reads files: values are only inspected to find build, port, depends_on,
 * env_file and healthcheck entries, environment values are never returned and
 * referenced files are never opened.
 */
export function parseCompose(content: string, file = "docker-compose.yml"): ComposeModel {
  const lineCounter = new LineCounter();
  const document = parseDocument(content, { lineCounter });
  const notes = new Notes(file);

  if (document.errors.length > 0) {
    const line = document.errors[0]?.linePos?.[0]?.line ?? 1;
    // The parser's own message can quote source text; only the position is kept.
    notes.add(`invalid YAML (line ${line})`);
    return { file, services: [], notes: notes.items };
  }

  const root = document.contents;
  if (!isMap(root)) {
    return { file, services: [], notes: notes.items };
  }
  const servicesNode = resolveNode(root.get("services", true), document);
  if (!isMap(servicesNode)) {
    return { file, services: [], notes: notes.items };
  }

  const lineOf = (node: unknown): number | undefined => {
    if (!isNode(node) || node.range === null || node.range === undefined) {
      return undefined;
    }
    return lineCounter.linePos(node.range[0]).line;
  };

  const services: ComposeService[] = [];
  for (const pair of servicesNode.items) {
    if (services.length >= MAX_COMPOSE_SERVICES) {
      notes.add(`more than ${MAX_COMPOSE_SERVICES} services; the rest is ignored`);
      break;
    }
    const name = scalarText(pair.key);
    if (name === undefined) {
      notes.add("a service name is not a scalar");
      continue;
    }
    const value = resolveNode(pair.value, document);
    if (!isMap(value)) {
      notes.add(`service "${name}" is not a map`);
      continue;
    }
    const entries = mapEntries(value, document);
    const service: ComposeService = {
      name,
      ports: [],
      dependsOn: [],
      envFiles: [],
    };
    const serviceLine = lineOf(pair.key);
    if (serviceLine !== undefined) {
      service.line = serviceLine;
    }

    for (const entry of entries) {
      switch (entry.key) {
        case "build": {
          const build = parseBuild(entry.value, document, lineOf);
          if (build !== undefined) {
            service.build = build;
          }
          break;
        }
        case "ports":
          service.ports.push(...parsePorts(entry.value, document, name, notes, lineOf));
          break;
        case "depends_on":
          service.dependsOn = parseDependsOn(entry.value, document, name, notes);
          break;
        case "env_file":
          service.envFiles = parseEnvFiles(entry.value, document, name, notes);
          break;
        case "healthcheck": {
          const healthcheck = parseHealthcheck(entry.value, document, lineOf);
          if (healthcheck !== undefined) {
            service.healthcheck = healthcheck;
          }
          break;
        }
        default:
          // image, environment, volumes, networks, ... are not needed yet.
          break;
      }
    }
    services.push(service);
  }

  services.sort((left, right) => compare(left.name, right.name));
  return { file, services, notes: notes.items };
}

/** A note collector: deduplicated, bounded and never carrying source text. */
class Notes {
  readonly items: string[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly file: string) {}

  add(message: string): void {
    const note = `${this.file}: ${message}`;
    if (this.seen.has(note) || this.items.length >= MAX_COMPOSE_NOTES) {
      return;
    }
    this.seen.add(note);
    this.items.push(note);
  }
}

function resolveNode(node: unknown, document: Document): unknown {
  let current = node;
  for (let depth = 0; depth < MAX_MERGE_DEPTH && isAlias(current); depth += 1) {
    current = current.resolve(document);
  }
  return current;
}

/**
 * The entries of a map with `<<` merge keys expanded. Explicit keys win over
 * merged ones, and in a merge sequence the earlier map wins, as YAML defines.
 */
function mapEntries(map: YAMLMap, document: Document, depth = 0): MapEntry[] {
  const entries: MapEntry[] = [];
  const merged: MapEntry[] = [];
  const seen = new Set<string>();

  for (const pair of map.items) {
    const key = scalarText(pair.key);
    if (key === undefined) {
      continue;
    }
    if (key === "<<") {
      merged.push(...mergeEntries(pair.value, document, depth + 1));
      continue;
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    entries.push({ key, value: pair.value });
  }

  for (const entry of merged) {
    if (!seen.has(entry.key)) {
      seen.add(entry.key);
      entries.push(entry);
    }
  }
  return entries;
}

function mergeEntries(value: unknown, document: Document, depth: number): MapEntry[] {
  if (depth > MAX_MERGE_DEPTH) {
    return [];
  }
  const node = resolveNode(value, document);
  if (isMap(node)) {
    return mapEntries(node, document, depth);
  }
  if (isSeq(node)) {
    const entries: MapEntry[] = [];
    const seen = new Set<string>();
    for (const item of node.items) {
      for (const entry of mergeEntries(item, document, depth + 1)) {
        if (!seen.has(entry.key)) {
          seen.add(entry.key);
          entries.push(entry);
        }
      }
    }
    return entries;
  }
  return [];
}

function parseBuild(
  value: unknown,
  document: Document,
  lineOf: (node: unknown) => number | undefined,
): ComposeBuild | undefined {
  const node = resolveNode(value, document);
  const line = lineOf(node);
  if (isMap(node)) {
    const context = scalarText(resolveNode(node.get("context", true), document));
    const dockerfile = scalarText(resolveNode(node.get("dockerfile", true), document));
    return {
      ...(context === undefined ? {} : { context }),
      ...(dockerfile === undefined ? {} : { dockerfile }),
      ...(line === undefined ? {} : { line }),
    };
  }
  const context = scalarText(node);
  if (context === undefined) {
    return undefined;
  }
  return { context, ...(line === undefined ? {} : { line }) };
}

type ShortPort =
  | { kind: "ok"; target: number; published?: number; protocol: string }
  | { kind: "range" }
  | { kind: "invalid" };

function parsePorts(
  value: unknown,
  document: Document,
  service: string,
  notes: Notes,
  lineOf: (node: unknown) => number | undefined,
): ComposePort[] {
  const node = resolveNode(value, document);
  const items = isSeq(node) ? node.items : [node];
  const ports: ComposePort[] = [];

  for (const item of items) {
    const entry = resolveNode(item, document);
    const line = lineOf(entry);
    if (isMap(entry)) {
      const target = intValue(resolveNode(entry.get("target", true), document));
      const published = intValue(resolveNode(entry.get("published", true), document));
      const protocol =
        scalarText(resolveNode(entry.get("protocol", true), document))?.toLowerCase() ?? "tcp";
      if (target === undefined || !isValidPort(target)) {
        notes.add(`service "${service}" has an invalid port target`);
        continue;
      }
      if (published !== undefined && !isValidPort(published)) {
        notes.add(`service "${service}" has an invalid published port`);
        continue;
      }
      ports.push({
        target,
        ...(published === undefined ? {} : { published }),
        protocol,
        ...(line === undefined ? {} : { line }),
      });
      continue;
    }

    const text = scalarText(entry);
    if (text === undefined) {
      notes.add(`service "${service}" has an unsupported port entry`);
      continue;
    }
    const parsed = parseShortPort(text);
    if (parsed.kind === "range") {
      notes.add(`service "${service}" uses a port range, which is not supported`);
      continue;
    }
    if (parsed.kind === "invalid") {
      notes.add(`service "${service}" has an invalid port entry`);
      continue;
    }
    ports.push({
      target: parsed.target,
      ...(parsed.published === undefined ? {} : { published: parsed.published }),
      protocol: parsed.protocol,
      ...(line === undefined ? {} : { line }),
    });
  }
  return ports;
}

/** `[[HOST:]PUBLISHED:]TARGET[/PROTOCOL]`, with an IPv6 host in brackets. */
function parseShortPort(text: string): ShortPort {
  const [portPart = "", protocolPart] = text.trim().split("/");
  const protocol = (protocolPart ?? "tcp").toLowerCase();
  if (!/^[a-z][a-z0-9]*$/.test(protocol)) {
    return { kind: "invalid" };
  }

  let rest = portPart;
  if (rest.startsWith("[")) {
    const close = rest.indexOf("]");
    if (close === -1) {
      return { kind: "invalid" };
    }
    rest = rest.slice(close + 1).replace(/^:/, "");
  }
  const tokens = rest.split(":");
  const targetText = tokens[tokens.length - 1] ?? "";
  const publishedText = tokens.length > 1 ? (tokens[tokens.length - 2] ?? "") : "";
  const isRange = (token: string): boolean => /^\d+-\d+$/.test(token);
  if (isRange(targetText) || isRange(publishedText)) {
    return { kind: "range" };
  }

  const target = toPort(targetText);
  if (target === undefined) {
    return { kind: "invalid" };
  }
  if (publishedText === "") {
    return { kind: "ok", target, protocol };
  }
  const published = toPort(publishedText);
  if (published === undefined) {
    return { kind: "invalid" };
  }
  return { kind: "ok", target, published, protocol };
}

function parseDependsOn(
  value: unknown,
  document: Document,
  service: string,
  notes: Notes,
): string[] {
  const node = resolveNode(value, document);
  const names: string[] = [];
  if (isSeq(node)) {
    for (const item of node.items) {
      const name = scalarText(resolveNode(item, document));
      if (name === undefined) {
        notes.add(`service "${service}" has a non-scalar depends_on entry`);
        continue;
      }
      names.push(name);
    }
  } else if (isMap(node)) {
    for (const pair of node.items) {
      const name = scalarText(pair.key);
      if (name !== undefined) {
        names.push(name);
      }
    }
  } else {
    notes.add(`service "${service}" has an unsupported depends_on entry`);
  }
  return [...new Set(names)];
}

function parseEnvFiles(
  value: unknown,
  document: Document,
  service: string,
  notes: Notes,
): string[] {
  const node = resolveNode(value, document);
  const files: string[] = [];
  for (const item of isSeq(node) ? node.items : [node]) {
    const entry = resolveNode(item, document);
    const file = isMap(entry)
      ? scalarText(resolveNode(entry.get("path", true), document))
      : scalarText(entry);
    if (file === undefined) {
      notes.add(`service "${service}" has an env_file entry without a path`);
      continue;
    }
    files.push(file);
  }
  return [...new Set(files)];
}

function parseHealthcheck(
  value: unknown,
  document: Document,
  lineOf: (node: unknown) => number | undefined,
): ComposeHealthcheck | undefined {
  const node = resolveNode(value, document);
  if (!isMap(node)) {
    return undefined;
  }
  const line = lineOf(node);
  const testNode = resolveNode(node.get("test", true), document);
  const disabled =
    booleanValue(resolveNode(node.get("disable", true), document)) === true || testIsNone(testNode);
  const test = healthcheckTest(testNode);
  if (!disabled && test.length === 0) {
    return undefined;
  }
  return {
    form: isSeq(testNode) ? "exec" : "shell",
    test,
    disabled,
    ...(line === undefined ? {} : { line }),
  };
}

function healthcheckTest(node: unknown): string[] {
  const resolved = isSeq(node) ? node.items : [node];
  const test: string[] = [];
  for (const item of resolved) {
    const text = scalarText(item);
    if (text !== undefined) {
      test.push(text);
    }
  }
  return test;
}

function testIsNone(node: unknown): boolean {
  if (!isSeq(node) || node.items.length !== 1) {
    return false;
  }
  return scalarText(node.items[0])?.toUpperCase() === "NONE";
}

function intValue(node: unknown): number | undefined {
  if (isScalar(node) && typeof node.value === "number") {
    return node.value;
  }
  const text = scalarText(node);
  return text === undefined ? undefined : toPort(text);
}

function toPort(text: string): number | undefined {
  if (!/^\d+$/.test(text)) {
    return undefined;
  }
  const port = Number(text);
  return isValidPort(port) ? port : undefined;
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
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

function booleanValue(node: unknown): boolean | undefined {
  if (!isScalar(node)) {
    return undefined;
  }
  const value: unknown = node.value;
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
