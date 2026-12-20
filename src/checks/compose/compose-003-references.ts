import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type ComposeModel, type ComposeService, parseCompose } from "./parse-compose.js";

const RULE_ID = "RVT-DOCKER-003";
const CATEGORY = "docker";
const SEVERITY = "high" as const;

/** A single Compose file larger than this is skipped with a note. */
const MAX_RULE_FILE_BYTES = 2 * 1024 * 1024;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

/** Reference text in messages and notes is bounded like every evidence value. */
const MAX_REFERENCE_LENGTH = 120;

/** A URL scheme marks a remote build context, which the MVP does not resolve. */
const REMOTE_REFERENCE = /^[a-z][a-z0-9+.-]*:\/\//i;

type ReferenceKind = "build.context" | "build.dockerfile" | "depends_on" | "env_file";

interface BrokenReference {
  composeFile: string;
  service: string;
  kind: ReferenceKind;
  /** The reference exactly as written (bounded when rendered). */
  reference: string;
  /** Root-relative POSIX path that was checked. */
  expectedPath: string;
  line?: number;
}

/** What a path on disk turned out to be. */
type PathKind = "file" | "directory" | "missing" | "other" | "unreadable";

export const compose003ReferencesRule: RuleDefinition = {
  id: RULE_ID,
  title: "Compose references missing build context or service",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks Compose build contexts, Dockerfiles, depends_on services and env_file paths against the files they name.",
  rationale:
    "A Compose file that points at a context, Dockerfile, service or env_file that does not exist fails only when someone runs docker compose up, and every file involved looks valid on its own. RVT resolves the references statically, without a Docker daemon and without opening the referenced files.",
  detection:
    "Resolves build.context (default .), build.dockerfile (relative to the context, default Dockerfile), every depends_on name and every env_file path relative to the Compose file, and reports one finding per reference whose path is missing or has the wrong kind.",
  limitations:
    "Compose extends, include, profiles and dockerfile_inline are not resolved; remote, absolute and root-escaping references (and interpolated env_file paths) are notes, not findings; env_file required:false is not distinguished; referenced files are never opened.",
  applicability: { files: ["docker-compose.yml", "compose.yaml"] },
  documentationPath: "docs/rules/RVT-DOCKER-003.md",
  since: "0.4.0",
  status: "active",
  run: inspectComposeReferences,
};

async function inspectComposeReferences(context: RuleContext): Promise<RuleOutcome> {
  const { composeFiles } = context.stack.infrastructure;
  if (composeFiles.length === 0) {
    return { findings: [], notApplicable: "no Docker Compose file detected" };
  }

  const notes: string[] = [];
  const models: ComposeModel[] = [];
  for (const composeFile of composeFiles) {
    const content = await readTextFile(context.root, composeFile, notes);
    if (content === undefined) {
      continue;
    }
    const model = parseCompose(content, composeFile);
    notes.push(...model.notes);
    models.push(model);
  }

  const serviceNames = servicesByDirectory(models);
  const findings: Finding[] = [];
  for (const model of models) {
    const defined = serviceNames.get(path.posix.dirname(model.file)) ?? new Set<string>();
    for (const service of model.services) {
      const broken = await brokenReferences(context.root, model.file, service, defined, notes);
      findings.push(...broken.map(referenceFinding));
    }
  }

  const outcome: RuleOutcome = { findings };
  const note = boundedNote(notes);
  if (note !== undefined) {
    outcome.note = note;
  }
  return outcome;
}

/**
 * Service names per directory: Compose merges override files, so a depends_on
 * name may be defined in a sibling file of the same directory.
 */
function servicesByDirectory(models: readonly ComposeModel[]): Map<string, Set<string>> {
  const byDirectory = new Map<string, Set<string>>();
  for (const model of models) {
    const directory = path.posix.dirname(model.file);
    const names = byDirectory.get(directory) ?? new Set<string>();
    for (const service of model.services) {
      names.add(service.name);
    }
    byDirectory.set(directory, names);
  }
  return byDirectory;
}

async function brokenReferences(
  root: string,
  composeFile: string,
  service: ComposeService,
  definedServices: ReadonlySet<string>,
  notes: string[],
): Promise<BrokenReference[]> {
  const broken: BrokenReference[] = [];

  const build = service.build;
  if (build !== undefined) {
    const line = build.line ?? service.line;
    const contextReference = build.context ?? ".";
    const resolvedContext = resolveReference(composeFile, contextReference, notes);
    if (resolvedContext !== undefined) {
      const contextKind = await inspectPath(root, resolvedContext, notes);
      // An unreadable path was already noted and is never reported as missing.
      if (contextKind !== "unreadable") {
        if (contextKind !== "directory") {
          broken.push(
            brokenReference(
              composeFile,
              service,
              "build.context",
              contextReference,
              resolvedContext,
              line,
            ),
          );
        } else {
          // Only a usable context makes the Dockerfile check meaningful.
          const dockerfileReference = build.dockerfile ?? "Dockerfile";
          const resolvedDockerfile = resolveDockerfile(
            composeFile,
            resolvedContext,
            dockerfileReference,
            notes,
          );
          if (resolvedDockerfile !== undefined) {
            const dockerfileKind = await inspectPath(root, resolvedDockerfile, notes);
            if (dockerfileKind !== "unreadable" && dockerfileKind !== "file") {
              broken.push(
                brokenReference(
                  composeFile,
                  service,
                  "build.dockerfile",
                  dockerfileReference,
                  resolvedDockerfile,
                  line,
                ),
              );
            }
          }
        }
      }
    }
  }

  for (const name of service.dependsOn) {
    if (definedServices.has(name)) {
      continue;
    }
    broken.push(brokenReference(composeFile, service, "depends_on", name, name, service.line));
  }

  for (const envFile of service.envFiles) {
    const resolved = resolveReference(composeFile, envFile, notes);
    if (resolved === undefined) {
      continue;
    }
    const kind = await inspectPath(root, resolved, notes);
    if (kind !== "unreadable" && kind !== "file") {
      broken.push(
        brokenReference(composeFile, service, "env_file", envFile, resolved, service.line),
      );
    }
  }

  return broken;
}

function brokenReference(
  composeFile: string,
  service: ComposeService,
  kind: ReferenceKind,
  reference: string,
  expectedPath: string,
  line: number | undefined,
): BrokenReference {
  return {
    composeFile,
    service: service.name,
    kind,
    reference,
    expectedPath,
    ...(line === undefined ? {} : { line }),
  };
}

/**
 * Root-relative POSIX path of a reference, or undefined when it must not be
 * inspected: remote, absolute, interpolated or escaping the project root.
 */
function resolveReference(
  composeFile: string,
  reference: string,
  notes: string[],
): string | undefined {
  const trimmed = reference.trim();
  const label = bound(trimmed, MAX_REFERENCE_LENGTH);
  if (trimmed === "") {
    notes.push(`${composeFile}: an empty reference is not inspected`);
    return undefined;
  }
  if (isRemoteReference(trimmed)) {
    notes.push(`${composeFile}: remote reference "${label}" is not inspected`);
    return undefined;
  }
  if (isAbsoluteReference(trimmed)) {
    notes.push(`${composeFile}: absolute reference "${label}" is not inspected`);
    return undefined;
  }
  if (trimmed.includes("$")) {
    notes.push(`${composeFile}: interpolated reference "${label}" is not inspected`);
    return undefined;
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(composeFile), trimmed));
  if (resolved === ".." || resolved.startsWith("../")) {
    notes.push(`${composeFile}: reference "${label}" escapes the project root`);
    return undefined;
  }
  return resolved;
}

/** The Dockerfile path is relative to the build context, as Compose defines. */
function resolveDockerfile(
  composeFile: string,
  contextPath: string,
  dockerfile: string,
  notes: string[],
): string | undefined {
  const trimmed = dockerfile.trim();
  const label = bound(trimmed, MAX_REFERENCE_LENGTH);
  if (trimmed === "") {
    notes.push(`${composeFile}: an empty dockerfile reference is not inspected`);
    return undefined;
  }
  if (isRemoteReference(trimmed) || isAbsoluteReference(trimmed)) {
    notes.push(`${composeFile}: dockerfile reference "${label}" is not inspected`);
    return undefined;
  }
  if (trimmed.includes("$")) {
    notes.push(`${composeFile}: interpolated dockerfile reference "${label}" is not inspected`);
    return undefined;
  }
  const resolved = path.posix.normalize(path.posix.join(contextPath, trimmed));
  if (resolved === ".." || resolved.startsWith("../")) {
    notes.push(`${composeFile}: dockerfile reference "${label}" escapes the project root`);
    return undefined;
  }
  return resolved;
}

function isRemoteReference(reference: string): boolean {
  return (
    REMOTE_REFERENCE.test(reference) ||
    reference.startsWith("git@") ||
    reference.startsWith("github.com/")
  );
}

function isAbsoluteReference(reference: string): boolean {
  return path.posix.isAbsolute(reference) || path.win32.isAbsolute(reference);
}

/** Metadata only: the referenced path is stat'ed, never opened. */
async function inspectPath(root: string, relative: string, notes: string[]): Promise<PathKind> {
  const absolute = path.resolve(root, relative);
  try {
    const info = await stat(absolute);
    if (info.isDirectory()) {
      return "directory";
    }
    if (info.isFile()) {
      return "file";
    }
    return "other";
  } catch (error) {
    const code = nodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return "missing";
    }
    notes.push(`cannot inspect ${relative} (${code ?? "unknown error"})`);
    return "unreadable";
  }
}

function referenceFinding(broken: BrokenReference): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Compose references missing build context or service",
    message: referenceMessage(broken),
    location: {
      file: broken.composeFile,
      ...(broken.line === undefined ? {} : { line: broken.line }),
    },
    evidence: {
      composeFile: broken.composeFile,
      service: broken.service,
      reference: `${broken.kind}: ${bound(broken.reference, MAX_REFERENCE_LENGTH)}`,
      expectedPath: broken.expectedPath,
      exists: false,
    },
    recommendation: referenceRecommendation(broken.kind),
  };
}

function referenceMessage(broken: BrokenReference): string {
  const service = `Compose service "${bound(broken.service, MAX_REFERENCE_LENGTH)}"`;
  const reference = bound(broken.reference, MAX_REFERENCE_LENGTH);
  switch (broken.kind) {
    case "build.context":
      return `${service} builds from context "${reference}", which is missing or not a directory.`;
    case "build.dockerfile":
      return `${service} builds with Dockerfile "${bound(broken.expectedPath, MAX_REFERENCE_LENGTH)}", which is missing or not a file.`;
    case "depends_on":
      return `${service} depends on "${reference}", which no service in the same directory defines.`;
    case "env_file":
      return `${service} loads env_file "${reference}", which is missing or not a file.`;
  }
}

function referenceRecommendation(kind: ReferenceKind): string {
  switch (kind) {
    case "build.context":
      return "Fix build.context or create the context directory.";
    case "build.dockerfile":
      return "Point build.dockerfile at an existing file or add it to the context.";
    case "depends_on":
      return "Define the service or remove it from depends_on.";
    case "env_file":
      return "Point env_file at an existing file or remove the entry.";
  }
}

/** Reads one root-relative file with the shared size cap; notes on failure. */
async function readTextFile(
  root: string,
  relative: string,
  notes: string[],
): Promise<string | undefined> {
  const absolute = path.resolve(root, relative);
  try {
    const size = (await stat(absolute)).size;
    if (size > MAX_RULE_FILE_BYTES) {
      notes.push(`${relative} exceeds the ${MAX_RULE_FILE_BYTES} byte input limit`);
      return undefined;
    }
    return await readFile(absolute, "utf8");
  } catch (error) {
    notes.push(`cannot read ${relative} (${nodeErrorCode(error) ?? "unknown error"})`);
    return undefined;
  }
}

function boundedNote(entries: readonly string[]): string | undefined {
  const unique = [...new Set(entries)];
  if (unique.length === 0) {
    return undefined;
  }
  const shown = unique.slice(0, MAX_NOTE_ENTRIES);
  const suffix =
    unique.length > MAX_NOTE_ENTRIES ? `; ${unique.length - MAX_NOTE_ENTRIES} more` : "";
  return bound(`${shown.join("; ")}${suffix}`, MAX_NOTE_LENGTH);
}

function bound(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
