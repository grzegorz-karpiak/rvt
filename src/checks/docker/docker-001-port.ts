import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type ComposeModel, parseCompose } from "../compose/parse-compose.js";
import { scanListenPorts } from "./listen-ports.js";
import { type DockerfileModel, DockerfileParseError, parseDockerfile } from "./parse-dockerfile.js";

const RULE_ID = "RVT-DOCKER-001";
const CATEGORY = "docker";
const SEVERITY = "high" as const;

/** A single Dockerfile or Compose file larger than this is skipped with a note. */
const MAX_RULE_FILE_BYTES = 2 * 1024 * 1024;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

/** Facts listed per source in the message; the rest is summarized. */
const MAX_FACTS_PER_SOURCE = 5;

type PortSourceKind = "application" | "dockerfile" | "compose";

interface PortFact {
  port: number;
  /** Last port of a range; absent for a single port. */
  end?: number;
  /** Root-relative POSIX file of the declaration. */
  file: string;
  line?: number;
  /** Service name for Compose facts. */
  service?: string;
}

interface PortSource {
  /** `application`, `dockerfile:<path>` or `compose:<file>:<service>`. */
  id: string;
  kind: PortSourceKind;
  facts: PortFact[];
}

export const docker001PortRule: RuleDefinition = {
  id: RULE_ID,
  title: "Container port declarations disagree",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks the ports an application listens on against Dockerfile EXPOSE declarations and Compose port mappings.",
  rationale:
    "A container that listens on a different port than the image exposes or Compose maps is unreachable after deploy, and each file alone looks correct; only the cross-layer join catches it, without a Docker daemon.",
  detection:
    "Extracts static listen ports from JS/TS sources, EXPOSE ports from the final Dockerfile stage and container-side Compose ports of services that build from the repository; fires one finding when at least two sources have facts and no port is common to all of them.",
  limitations:
    "Only static listen calls are proven (env-dependent or computed ports are notes); only the final Dockerfile stage is compared; Compose services without a build section, host-side published ports and non-TCP ports are not compared.",
  applicability: { files: ["Dockerfile", "docker-compose.yml", "compose.yaml"] },
  documentationPath: "docs/rules/RVT-DOCKER-001.md",
  since: "0.4.0",
  status: "active",
  run: inspectPortDeclarations,
};

async function inspectPortDeclarations(context: RuleContext): Promise<RuleOutcome> {
  const { dockerfiles, composeFiles } = context.stack.infrastructure;
  if (dockerfiles.length === 0 && composeFiles.length === 0) {
    return { findings: [], notApplicable: "no Dockerfile or Docker Compose file detected" };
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

  const usedDockerfiles = new Set<string>();
  if (dockerfiles.includes("Dockerfile")) {
    usedDockerfiles.add("Dockerfile");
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
        usedDockerfiles.add(resolved);
      }
    }
  }

  const sources: PortSource[] = [];
  const listen = await scanListenPorts(
    context.root,
    context.ignore === undefined ? {} : { ignore: context.ignore },
  );
  notes.push(...listen.notes);
  notes.push(
    ...listen.dynamic.map((entry) => `dynamic listen port at ${entry.file}:${entry.line}`),
  );
  if (listen.ports.length > 0) {
    sources.push({
      id: "application",
      kind: "application",
      facts: listen.ports.map((entry) => ({
        port: entry.port,
        file: entry.file,
        line: entry.line,
      })),
    });
  }

  for (const dockerfile of [...usedDockerfiles].sort(compare)) {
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
    const facts = (finalStage?.exposedPorts ?? [])
      .filter((entry) => entry.protocol === "tcp")
      .map((entry) => ({
        port: entry.port,
        ...(entry.end === undefined ? {} : { end: entry.end }),
        file: dockerfile,
        line: entry.line,
      }));
    if (facts.length > 0) {
      sources.push({ id: `dockerfile:${dockerfile}`, kind: "dockerfile", facts });
    }
  }

  for (const model of composeModels) {
    for (const service of model.services) {
      if (service.build === undefined) {
        continue;
      }
      const facts = service.ports
        .filter((entry) => entry.protocol.toLowerCase() === "tcp")
        .map((entry) => ({
          port: entry.target,
          file: model.file,
          ...(entry.line === undefined ? {} : { line: entry.line }),
          service: service.name,
        }));
      if (facts.length > 0) {
        sources.push({ id: `compose:${model.file}:${service.name}`, kind: "compose", facts });
      }
    }
  }

  const note = boundedNote(notes);
  if (sources.length < 2) {
    return note === undefined ? { findings: [] } : { findings: [], note };
  }
  if (firstCommonPort(sources) !== undefined) {
    const partial = boundedNote([...notes, ...partialMismatchNotes(sources)]);
    return partial === undefined ? { findings: [] } : { findings: [], note: partial };
  }

  const outcome: RuleOutcome = { findings: [portMismatchFinding(sources)] };
  if (note !== undefined) {
    outcome.note = note;
  }
  return outcome;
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

/** A port present in every source, or undefined when the sources disagree. */
function firstCommonPort(sources: readonly PortSource[]): number | undefined {
  const first = sources[0];
  if (first === undefined) {
    return undefined;
  }
  for (const fact of first.facts) {
    const end = fact.end ?? fact.port;
    for (let port = fact.port; port <= end; port += 1) {
      if (sources.every((source) => source.facts.some((entry) => includes(entry, port)))) {
        return port;
      }
    }
  }
  return undefined;
}

function includes(fact: PortFact, port: number): boolean {
  return fact.port <= port && port <= (fact.end ?? fact.port);
}

/** Ports that at least one source declares and another does not. */
function partialMismatchNotes(sources: readonly PortSource[]): string[] {
  const notes: string[] = [];
  for (const source of sources) {
    for (const fact of source.facts) {
      const others = sources.filter((entry) => entry !== source);
      const end = fact.end ?? fact.port;
      const missing = others.some(
        (other) => !other.facts.some((entry) => rangesOverlap(entry, fact.port, end)),
      );
      if (missing) {
        notes.push(`${portLabel(fact)} (${sourceLabel(source)})`);
      }
    }
  }
  return [...new Set(notes)];
}

function rangesOverlap(fact: PortFact, start: number, end: number): boolean {
  return fact.port <= end && start <= (fact.end ?? fact.port);
}

function portMismatchFinding(sources: readonly PortSource[]): Finding {
  const ordered = [...sources].sort((left, right) => sourceRank(left) - sourceRank(right));
  const location = ordered[0]?.facts[0];
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Container port declarations disagree",
    message: `Port declarations disagree: ${ordered.map(describeSource).join("; ")}.`,
    ...(location === undefined
      ? {}
      : {
          location: {
            file: location.file,
            ...(location.line === undefined ? {} : { line: location.line }),
          },
        }),
    evidence: evidenceOf(ordered),
    recommendation:
      "Make the application listen port, the final-stage EXPOSE and the Compose container port agree (or one of them explicitly configurable).",
  };
}

function evidenceOf(sources: readonly PortSource[]): Record<string, string> {
  const evidence: Record<string, string> = {};
  for (const source of sources) {
    evidence[`${source.kind}Ports`] = source.facts.map(portLabel).join(", ");
  }
  evidence.sources = sources.map(sourceLabel).join(", ");
  return evidence;
}

function describeSource(source: PortSource): string {
  const shown = source.facts.slice(0, MAX_FACTS_PER_SOURCE).map(portLabel);
  const suffix =
    source.facts.length > MAX_FACTS_PER_SOURCE
      ? `, ${source.facts.length - MAX_FACTS_PER_SOURCE} more`
      : "";
  const verb =
    source.kind === "application"
      ? "application listens on"
      : source.kind === "dockerfile"
        ? "Dockerfile exposes"
        : "Compose maps";
  return `${verb} ${shown.join(", ")}${suffix}`;
}

function portLabel(fact: PortFact): string {
  const range = fact.end === undefined ? `${fact.port}` : `${fact.port}-${fact.end}`;
  return `${range} (${fact.file}${fact.line === undefined ? "" : `:${fact.line}`})`;
}

function sourceLabel(source: PortSource): string {
  return source.kind === "application" ? "application" : source.id;
}

/** Dockerfile first: the runtime declaration is the most likely culprit. */
function sourceRank(source: PortSource): number {
  if (source.kind === "dockerfile") return 0;
  if (source.kind === "compose") return 1;
  return 2;
}

function boundedNote(entries: readonly string[]): string | undefined {
  const unique = [...new Set(entries)];
  if (unique.length === 0) {
    return undefined;
  }
  const shown = unique.slice(0, MAX_NOTE_ENTRIES);
  const suffix =
    unique.length > MAX_NOTE_ENTRIES ? `; ${unique.length - MAX_NOTE_ENTRIES} more` : "";
  const text = `${shown.join("; ")}${suffix}`;
  return text.length > MAX_NOTE_LENGTH ? `${text.slice(0, MAX_NOTE_LENGTH - 3)}...` : text;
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
