import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type ComposeModel, parseCompose } from "../compose/parse-compose.js";
import {
  type DockerfileHealthcheck,
  type DockerfileModel,
  DockerfileParseError,
  type DockerfileStage,
  parseDockerfile,
} from "./parse-dockerfile.js";

const RULE_ID = "RVT-DOCKER-004";
const CATEGORY = "docker";
const SEVERITY = "high" as const;

/** A single Dockerfile or Compose file larger than this is skipped with a note. */
const MAX_RULE_FILE_BYTES = 2 * 1024 * 1024;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

/** The healthcheck command shown in the message and evidence is bounded. */
const MAX_COMMAND_LENGTH = 120;

/**
 * Healthcheck binaries this rule reasons about, mapped to the package that
 * provides them. Anything else is unknown and never fires.
 */
const KNOWN_BINARIES: ReadonlyMap<string, string> = new Map([
  ["curl", "curl"],
  ["wget", "wget"],
]);

/** Binaries shipped by Alpine's BusyBox applets. */
const ALPINE_BINARIES: ReadonlySet<string> = new Set(["wget"]);

/**
 * Binaries shipped by a base image whose contents are known. A base that is
 * absent from this table (distroless, scratch, every vendor image) is unknown
 * and never fires: RVT prefers silence over a guessed finding.
 */
const KNOWN_BASE_BINARIES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["debian", new Set<string>()],
  ["ubuntu", new Set<string>()],
  ["alpine", ALPINE_BINARIES],
  ["busybox", ALPINE_BINARIES],
]);

interface InspectedHealthcheck {
  /** The command text, bounded when rendered. */
  command: string;
}

export const docker004HealthcheckRule: RuleDefinition = {
  id: RULE_ID,
  title: "Healthcheck binary missing from the final stage",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks the binary a HEALTHCHECK runs against what the final Dockerfile stage installs, copies or inherits from its base image.",
  rationale:
    "A HEALTHCHECK that runs an absent binary marks the container unhealthy forever, while the Dockerfile, the base image and the healthcheck each look valid on their own. The cross-layer join between the healthcheck, the package installs and the copies of the final stage catches it without building an image or running a container.",
  detection:
    "Extracts the first command token of the final-stage HEALTHCHECK (exec and shell form), maps known binaries (curl, wget) to their packages, and fires when the base image is known to lack the binary and no RUN package install or COPY/ADD in that stage provides it.",
  limitations:
    "Only the final stage is inspected; only curl and wget are recognized; base contents are known only for debian, ubuntu, alpine and busybox, so distroless, scratch and every other base never fire; PATH, shell expansions, manually downloaded binaries and directory copies are not resolved.",
  applicability: { files: ["Dockerfile"] },
  documentationPath: "docs/rules/RVT-DOCKER-004.md",
  since: "0.4.0",
  status: "active",
  run: inspectHealthcheckBinaries,
};

async function inspectHealthcheckBinaries(context: RuleContext): Promise<RuleOutcome> {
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
    if (finalStage === undefined || finalStage.healthcheck === undefined) {
      continue;
    }
    const inspected = inspectHealthcheck(finalStage.healthcheck);
    const binary = healthcheckBinary(inspected);
    if (binary === undefined) {
      continue;
    }
    const provided = KNOWN_BINARIES.get(binary);
    if (provided === undefined) {
      continue;
    }
    // Unknown base: never fire. Known base: only fire when it lacks the binary.
    const resolvedBase = resolveStageAlias(finalStage.base, model, new Set());
    const baseProvides = resolvedBase === undefined ? undefined : baseBinaries(resolvedBase);
    if (baseProvides === undefined || baseProvides.has(binary)) {
      continue;
    }
    if (installsBinary(finalStage, binary, provided) || copiesBinary(finalStage, binary)) {
      continue;
    }
    findings.push(
      healthcheckFinding(
        dockerfile,
        finalStage,
        inspected,
        binary,
        resolvedBase ?? finalStage.base,
      ),
    );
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

/**
 * Tokens of the healthcheck command. Exec-form arrays may carry the `CMD` /
 * `CMD-SHELL` prefixes Docker accepts in the test field; `CMD-SHELL` wraps a
 * shell command string.
 */
function inspectHealthcheck(healthcheck: DockerfileHealthcheck): string[] {
  if (healthcheck.form === "shell") {
    return tokenize(healthcheck.test[0] ?? "");
  }
  const tokens = [...healthcheck.test];
  while (tokens.length > 1) {
    const head = (tokens[0] ?? "").toLowerCase();
    if (head === "cmd") {
      tokens.shift();
      continue;
    }
    if (head === "cmd-shell") {
      tokens.shift();
      return tokenize(tokens.join(" "));
    }
    break;
  }
  return tokens;
}

/** The first meaningful token as a bare binary name, or undefined when unsure. */
function healthcheckBinary(tokens: readonly string[]): string | undefined {
  for (const token of tokens) {
    const cleaned = stripQuotes(token);
    if (cleaned === "" || cleaned.startsWith("-")) {
      continue;
    }
    // Environment assignments before the command are not the binary.
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cleaned)) {
      continue;
    }
    if (cleaned.includes("$") || cleaned.includes("*") || cleaned.includes("(")) {
      return undefined;
    }
    const name = path.posix.basename(cleaned).toLowerCase();
    return name === "" ? undefined : name;
  }
  return undefined;
}

/** Binaries the base image ships, or undefined when the base is unknown. */
function baseBinaries(reference: string): ReadonlySet<string> | undefined {
  const lower = reference.toLowerCase();
  if (lower === "scratch" || lower.includes("distroless")) {
    return undefined;
  }
  const parsed = splitReference(reference);
  if (parsed === undefined) {
    return undefined;
  }
  if (parsed.tag.includes("alpine")) {
    return ALPINE_BINARIES;
  }
  return KNOWN_BASE_BINARIES.get(parsed.repository);
}

/** Follows `FROM <earlier stage>` so the real base image is inspected. */
function resolveStageAlias(
  reference: string,
  model: DockerfileModel,
  visited: Set<string>,
): string | undefined {
  const key = reference.toLowerCase();
  const stage = model.stages.find((entry) => entry.name?.toLowerCase() === key);
  if (stage === undefined) {
    return reference;
  }
  if (visited.has(key)) {
    return undefined;
  }
  visited.add(key);
  return resolveStageAlias(stage.base, model, visited);
}

/** Repository name and tag of an image reference; undefined when variable. */
function splitReference(reference: string): { repository: string; tag: string } | undefined {
  const trimmed = reference.trim();
  if (trimmed === "" || trimmed.includes("$")) {
    return undefined;
  }
  const withoutDigest = trimmed.split("@")[0] ?? trimmed;
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  const hasTag = lastColon > lastSlash;
  const name = hasTag ? withoutDigest.slice(0, lastColon) : withoutDigest;
  const tag = hasTag ? withoutDigest.slice(lastColon + 1) : "latest";
  return {
    repository: (name.slice(name.lastIndexOf("/") + 1) || name).toLowerCase(),
    tag: tag.toLowerCase(),
  };
}

/** Whether a RUN package install in the final stage provides the binary. */
function installsBinary(stage: DockerfileStage, binary: string, packageName: string): boolean {
  return stage.installedPackages.some((install) =>
    install.packages.some((name) => {
      const normalized = name.toLowerCase();
      return normalized === binary || normalized === packageName;
    }),
  );
}

/** Whether a COPY/ADD in the final stage provides the binary by name. */
function copiesBinary(stage: DockerfileStage, binary: string): boolean {
  return stage.copies.some(
    (copy) =>
      copy.sources.some((source) => path.posix.basename(source).toLowerCase() === binary) ||
      path.posix.basename(copy.destination).toLowerCase() === binary,
  );
}

function healthcheckFinding(
  dockerfile: string,
  stage: DockerfileStage,
  tokens: readonly string[],
  binary: string,
  baseImage: string,
): Finding {
  const command = bound(tokens.join(" "), MAX_COMMAND_LENGTH);
  const installs = stage.installedPackages.flatMap((install) =>
    install.packages.map((name) => `${name} (${install.manager})`),
  );
  const copies = stage.copies.map(
    (copy) => `${copy.destination}${copy.from === undefined ? "" : ` (from ${copy.from})`}`,
  );
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Healthcheck binary missing from the final stage",
    message: `HEALTHCHECK runs ${binary} but the final stage (${baseImage}) neither installs nor copies it: ${baseImage} ships no ${binary}, and no RUN install or COPY/ADD provides it (inspected ${installs.length} package installs, ${copies.length} copies).`,
    location: { file: dockerfile, line: stage.healthcheck?.line ?? stage.fromLine },
    evidence: {
      dockerfile,
      healthcheck: command,
      binary,
      baseImage,
      installedPackages: boundedList(installs) || "none",
      copiedPaths: boundedList(copies) || "none",
    },
    recommendation:
      "Install the binary in the final stage (for example RUN apt-get install -y curl), copy it from a builder stage, or drop the HEALTHCHECK.",
  };
}

function tokenize(text: string): string[] {
  return text.match(/\S+/g) ?? [];
}

function stripQuotes(token: string): string {
  return token.replace(/^['"]+|['"]+$/g, "");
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
