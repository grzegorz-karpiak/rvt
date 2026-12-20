import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type ComposeModel, parseCompose } from "../compose/parse-compose.js";
import {
  type DockerCommand,
  type DockerfileModel,
  DockerfileParseError,
  type DockerfileStage,
  parseDockerfile,
} from "./parse-dockerfile.js";

const RULE_ID = "RVT-DOCKER-002";
const CATEGORY = "docker";
const SEVERITY = "high" as const;

/** A single Dockerfile or Compose file larger than this is skipped with a note. */
const MAX_RULE_FILE_BYTES = 2 * 1024 * 1024;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

/** Paths listed per finding; the rest is summarized. */
const MAX_PATHS_SHOWN = 5;

/** Runtime script and archive extensions that make a bare token path-like. */
const RUNTIME_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".sh",
  ".bash",
  ".py",
  ".rb",
  ".php",
  ".jar",
  ".war",
  ".wasm",
]);

/** Conventional output directories a build command is trusted to fill. */
const OUTPUT_DIRECTORIES = new Set(["dist", "build", "out", ".next", "target", "public"]);

/** Commands that conventionally write build output into an output directory. */
const BUILD_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b/,
  /\b(?:vite|next|nest|turbo|rollup|webpack|esbuild)\s+build\b/,
  /\btsc\b/,
  /\bgo\s+build\b/,
  /\bcargo\s+build\b/,
  /\bmvn\b/,
  /\bgradle(?:w)?\b/,
  /\bdotnet\s+publish\b/,
  /\bmake\b/,
];

interface ArtifactReference {
  /** The token exactly as written in the command, quotes stripped. */
  raw: string;
  /** Absolute in-image path resolved against the stage WORKDIR. */
  resolved: string;
  line: number;
}

export const docker002ArtifactRule: RuleDefinition = {
  id: RULE_ID,
  title: "Final stage runs an artifact it never provides",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks the paths referenced by the final stage CMD/ENTRYPOINT against the files that stage copies or generates.",
  rationale:
    "A multi-stage build often copies sources into a builder stage and forgets the runtime artifact in the final stage; the image builds, then the container exits at startup. The cross-layer join between the runtime command and the final stage instructions catches it without building an image or running a container.",
  detection:
    "Extracts path-like tokens from the effective final-stage CMD/ENTRYPOINT (exec and shell form), resolves them against the stage WORKDIR, and fires one finding per Dockerfile for every path that no COPY/ADD destination and no RUN command provides.",
  limitations:
    "Only the final stage is inspected; WORKDIR changes after a COPY are approximated with the last WORKDIR; artifact generation is heuristic (a RUN that mentions the path or runs a known build command into a conventional output directory); image base contents and shell expansions are never resolved.",
  applicability: { files: ["Dockerfile"] },
  documentationPath: "docs/rules/RVT-DOCKER-002.md",
  since: "0.4.0",
  status: "active",
  run: inspectRuntimeArtifacts,
};

async function inspectRuntimeArtifacts(context: RuleContext): Promise<RuleOutcome> {
  const { dockerfiles, composeFiles } = context.stack.infrastructure;
  if (dockerfiles.length === 0) {
    return { findings: [], notApplicable: "no Dockerfile detected" };
  }

  const notes: string[] = [];
  const composeModels: ComposeModel[] = [];
  for (const composeFile of composeFiles) {
    const content = await readTextFile(context.root, composeFile, notes);
    if (content === undefined) {
      continue;
    }
    const model = parseCompose(content, composeFile);
    notes.push(...model.notes);
    composeModels.push(model);
  }

  const selected = selectDockerfiles(dockerfiles, composeModels);
  if (selected.length === 0) {
    return {
      findings: [],
      notApplicable: "no Dockerfile at the project root or referenced by a Compose service",
    };
  }

  const findings: Finding[] = [];
  for (const dockerfile of selected) {
    const content = await readTextFile(context.root, dockerfile, notes);
    if (content === undefined) {
      continue;
    }
    let model: DockerfileModel;
    try {
      model = parseDockerfile(content, dockerfile);
    } catch (error) {
      if (error instanceof DockerfileParseError) {
        notes.push(error.message);
        continue;
      }
      throw error;
    }
    const finalStage = model.stages[model.stages.length - 1];
    if (finalStage === undefined) {
      continue;
    }
    const missing = missingArtifacts(finalStage);
    if (missing.length > 0) {
      findings.push(artifactFinding(dockerfile, finalStage, missing));
    }
  }

  const outcome: RuleOutcome = { findings };
  const note = boundedNote(notes);
  if (note !== undefined) {
    outcome.note = note;
  }
  return outcome;
}

/** The root Dockerfile plus every Dockerfile a Compose service builds, sorted. */
function selectDockerfiles(
  dockerfiles: readonly string[],
  composeModels: readonly ComposeModel[],
): string[] {
  const used = new Set<string>();
  if (dockerfiles.includes("Dockerfile")) {
    used.add("Dockerfile");
  }
  for (const model of composeModels) {
    for (const service of model.services) {
      if (service.build === undefined) {
        continue;
      }
      const resolved = path.posix.normalize(
        path.posix.join(service.build.context ?? ".", service.build.dockerfile ?? "Dockerfile"),
      );
      if (dockerfiles.includes(resolved)) {
        used.add(resolved);
      }
    }
  }
  return [...used].sort(compare);
}

/** Referenced paths that the final stage neither copies nor generates. */
function missingArtifacts(stage: DockerfileStage): ArtifactReference[] {
  const seen = new Set<string>();
  const missing: ArtifactReference[] = [];
  for (const reference of runtimeReferences(stage)) {
    if (seen.has(reference.resolved)) {
      continue;
    }
    seen.add(reference.resolved);
    if (copyProvides(stage, reference.resolved) || runGenerates(stage, reference.resolved)) {
      continue;
    }
    missing.push(reference);
  }
  return missing;
}

/** Path-like tokens of the effective runtime command, resolved against WORKDIR. */
function runtimeReferences(stage: DockerfileStage): ArtifactReference[] {
  const workdir = stage.workdir ?? "/";
  const references: ArtifactReference[] = [];
  for (const command of runtimeCommands(stage)) {
    const tokens = command.form === "exec" ? command.argv : tokenize(command.argv[0] ?? "");
    for (const token of tokens) {
      const raw = stripQuotes(token);
      if (!looksLikePath(raw)) {
        continue;
      }
      references.push({ raw, resolved: resolveInImage(workdir, raw), line: command.line });
    }
  }
  return references;
}

/**
 * Docker semantics: CMD supplies default arguments to an exec-form ENTRYPOINT;
 * a shell-form ENTRYPOINT ignores CMD.
 */
function runtimeCommands(stage: DockerfileStage): DockerCommand[] {
  const entrypoint = stage.entrypoint;
  const cmd = stage.cmd;
  if (entrypoint === undefined) {
    return cmd === undefined ? [] : [cmd];
  }
  if (entrypoint.form === "shell") {
    return [entrypoint];
  }
  return cmd === undefined ? [entrypoint] : [entrypoint, cmd];
}

function looksLikePath(token: string): boolean {
  if (token === "" || token === "." || token === "..") {
    return false;
  }
  if (token.startsWith("-") || token.includes("$") || token.includes("*")) {
    return false;
  }
  if (token.includes("/")) {
    return true;
  }
  return RUNTIME_EXTENSIONS.has(path.posix.extname(token).toLowerCase());
}

function stripQuotes(token: string): string {
  return token.replace(/^['"]+|['"]+$/g, "");
}

function tokenize(text: string): string[] {
  return text.match(/\S+/g) ?? [];
}

function resolveInImage(workdir: string, reference: string): string {
  return reference.startsWith("/")
    ? path.posix.normalize(reference)
    : path.posix.normalize(path.posix.join(workdir, reference));
}

/**
 * Whether a COPY/ADD in the final stage can provide the path. A directory-like
 * source may fill anything under the destination; a file-like source provides
 * only its own name at the destination. The heuristic stays conservative: an
 * unprovable copy suppresses the finding instead of producing a false one.
 */
function copyProvides(stage: DockerfileStage, target: string): boolean {
  const workdir = stage.workdir ?? "/";
  for (const copy of stage.copies) {
    const destination = copy.destination.startsWith("/")
      ? path.posix.normalize(copy.destination)
      : path.posix.normalize(path.posix.join(workdir, copy.destination));
    if (target === destination) {
      return true;
    }
    const prefix = destination === "/" ? "/" : `${destination}/`;
    if (copy.sources.some(isDirectoryLikeSource)) {
      if (target.startsWith(prefix)) {
        return true;
      }
      continue;
    }
    for (const source of copy.sources) {
      const joined = path.posix.join(destination, path.posix.basename(source));
      if (target === joined || target.startsWith(`${joined}/`)) {
        return true;
      }
    }
  }
  return false;
}

/** A source without an extension, or a bare `.`/`..`, is treated as a directory. */
function isDirectoryLikeSource(source: string): boolean {
  const name = path.posix.basename(source.replace(/\/+$/, ""));
  return name === "" || name === "." || name === ".." || path.posix.extname(name) === "";
}

/**
 * Whether a RUN command can be trusted to produce the path: it mentions the
 * path or its directory, or it is a known build command writing into a
 * conventional output directory.
 */
function runGenerates(stage: DockerfileStage, target: string): boolean {
  const directoryName = path.posix.basename(path.posix.dirname(target));
  const segments = target.split("/").filter((segment) => segment !== "");
  for (const run of stage.runCommands) {
    const text = run.command;
    if (text.includes(target)) {
      return true;
    }
    if (directoryName !== "." && directoryName !== "/" && text.includes(directoryName)) {
      return true;
    }
    if (hasBuildCommand(text) && segments.some((segment) => OUTPUT_DIRECTORIES.has(segment))) {
      return true;
    }
  }
  return false;
}

function hasBuildCommand(text: string): boolean {
  // `tsc --noEmit` type-checks without writing anything.
  if (text.includes("--noEmit")) {
    return false;
  }
  return BUILD_COMMAND_PATTERNS.some((pattern) => pattern.test(text));
}

function artifactFinding(
  dockerfile: string,
  stage: DockerfileStage,
  missing: readonly ArtifactReference[],
): Finding {
  const shown = missing.slice(0, MAX_PATHS_SHOWN);
  const suffix =
    missing.length > MAX_PATHS_SHOWN ? `, ${missing.length - MAX_PATHS_SHOWN} more` : "";
  const runtimeCommand = describeRuntime(stage);
  const paths = shown.map((entry) => `${entry.resolved} (${dockerfile}:${entry.line})`);
  const first = missing[0];
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Final stage runs an artifact it never provides",
    message: `The final stage runs ${runtimeCommand} but ${paths.join(", ")}${suffix} is never copied or generated.`,
    ...(first === undefined ? {} : { location: { file: dockerfile, line: first.line } }),
    evidence: {
      dockerfile,
      runtimeCommand,
      missingPaths: paths.join(", ") + suffix,
      providedBy: describeCopies(stage),
    },
    recommendation:
      "Copy the artifact into the final stage (COPY --from=<builder> …), build it there, or fix the CMD/ENTRYPOINT path.",
  };
}

function describeRuntime(stage: DockerfileStage): string {
  const text = runtimeCommands(stage)
    .flatMap((command) => command.argv)
    .join(" ")
    .trim();
  return text === "" ? "no command" : bound(text, 120);
}

function describeCopies(stage: DockerfileStage): string {
  if (stage.copies.length === 0) {
    return "no COPY/ADD in the final stage";
  }
  const labels = stage.copies.map(
    (copy) => `${copy.destination}${copy.from === undefined ? "" : ` (from ${copy.from})`}`,
  );
  return boundedList(labels);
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

function boundedList(entries: readonly string[]): string {
  if (entries.length <= MAX_NOTE_ENTRIES) {
    return entries.join(", ");
  }
  return `${entries.slice(0, MAX_NOTE_ENTRIES).join(", ")}, ${entries.length - MAX_NOTE_ENTRIES} more`;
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
