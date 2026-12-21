import { readFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type NodeVersionSource, parseWorkflows, type WorkflowJob } from "./parse-workflows.js";

const RULE_ID = "RVT-CI-002";
const CATEGORY = "ci";
const SEVERITY = "medium" as const;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;
/** Evidence values are bounded; never dump a file or range verbatim. */
const MAX_EVIDENCE_LENGTH = 120;

export const ci002NodeVersionRule: RuleDefinition = {
  id: RULE_ID,
  title: "Workflow Node version does not satisfy engines.node",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks the Node versions requested by GitHub Actions workflows (actions/setup-node and matrix values) against the engines.node range of the root manifest and of a job's workspace manifest.",
  rationale:
    "A workflow that installs a Node version outside engines.node is green locally and either fails in CI or silently tests a runtime the project does not support; the workflow and the manifest are two files that drift.",
  detection:
    "Parses .github/workflows with the shared ignore policy and collects actions/setup-node node-version and node-version-file values plus strategy.matrix.node-version entries. Static values are parsed as semver ranges and intersected with the root engines.node and, when the job working directory has its own manifest with engines.node, with that range too. An empty intersection is a finding at the value line.",
  limitations:
    "node-version-file paths are resolved from the repository root; lts/*, node, stable, GitHub expressions and non-semver file contents are notes; a workspace does not inherit the root engines, so the root range is checked as the repository-wide contract; ranges are intersected, so a floating version such as 24.x can satisfy both sides.",
  applicability: { files: [".github/workflows"] },
  documentationPath: "docs/rules/RVT-CI-002.md",
  since: "0.5.0",
  status: "active",
  run: inspectWorkflowNodeVersions,
};

async function inspectWorkflowNodeVersions(context: RuleContext): Promise<RuleOutcome> {
  const model = await parseWorkflows(
    context.root,
    context.ignore === undefined ? {} : { ignore: context.ignore },
  );
  if (model.workflows.length === 0 && model.notes.length === 0) {
    return { findings: [], notApplicable: "no GitHub Actions workflows" };
  }

  const findings: Finding[] = [];
  const noteEntries: string[] = model.notes.map(
    (note) => `${note.file}:${note.line}: ${note.message}`,
  );
  const cache = new Map<string, ManifestLookup>();
  const rootLookup = await nearestEngines(context.root, ".", cache);
  if (rootLookup.reason !== undefined) {
    noteEntries.push(`package.json: ${rootLookup.reason}`);
  }
  let compared = 0;
  let hasEngines = rootLookup.manifest !== undefined;

  for (const workflow of model.workflows) {
    for (const job of workflow.jobs) {
      const jobManifests = await manifestsForJob(context.root, job, rootLookup, cache);
      if (jobManifests.note !== undefined) {
        noteEntries.push(`${workflow.file}:${job.line}: ${jobManifests.note}`);
      }
      if (jobManifests.manifests.length > 0) {
        hasEngines = true;
      }

      for (const source of job.nodeVersions) {
        const read = await resolveVersion(context.root, source);
        if (!read.ok) {
          noteEntries.push(`${workflow.file}:${source.line}: ${read.note}`);
          continue;
        }
        const range = semver.validRange(read.version);
        if (range === null) {
          noteEntries.push(
            `${workflow.file}:${source.line}: unsupported Node version "${bounded(read.version)}"`,
          );
          continue;
        }
        for (const manifest of jobManifests.manifests) {
          compared += 1;
          if (!semver.intersects(range, manifest.range, { includePrerelease: false })) {
            findings.push(mismatchFinding(workflow.file, source, read.version, manifest));
          }
        }
      }
    }
  }

  const note = boundedNote(noteEntries);
  if (compared === 0) {
    const notApplicable = hasEngines
      ? "no static Node version in GitHub Actions workflows"
      : "no engines.node declared";
    return note === undefined ? { findings, notApplicable } : { findings, notApplicable, note };
  }
  return note === undefined ? { findings } : { findings, note };
}

interface Manifest {
  file: string;
  range: string;
}

interface ManifestLookup {
  manifest?: Manifest;
  reason?: string;
}

/** The root manifest plus the job's own manifest when it is a different file. */
async function manifestsForJob(
  root: string,
  job: WorkflowJob,
  rootLookup: ManifestLookup,
  cache: Map<string, ManifestLookup>,
): Promise<{ manifests: Manifest[]; note?: string }> {
  const lookup = await nearestEngines(root, job.workingDirectory ?? ".", cache);
  const manifests: Manifest[] = [];
  if (rootLookup.manifest !== undefined) {
    manifests.push(rootLookup.manifest);
  }
  if (lookup.manifest !== undefined && lookup.manifest.file !== rootLookup.manifest?.file) {
    manifests.push(lookup.manifest);
  }
  return lookup.reason === undefined ? { manifests } : { manifests, note: lookup.reason };
}

/**
 * Nearest `package.json` from `directory` up to the root that declares
 * `engines.node`, cached per directory. A directory outside the root is
 * refused, never read; a missing manifest is not an error.
 */
async function nearestEngines(
  root: string,
  directory: string,
  cache: Map<string, ManifestLookup>,
): Promise<ManifestLookup> {
  const normalized = normalizeDirectory(directory);
  if (normalized === undefined) {
    return { reason: `working-directory "${bounded(directory)}" escapes the project root` };
  }
  const cached = cache.get(normalized);
  if (cached !== undefined) {
    return cached;
  }

  let current = normalized;
  let lookup: ManifestLookup = {};
  for (;;) {
    const relative = current === "." ? "package.json" : `${current}/package.json`;
    let text: string;
    try {
      text = await readFile(path.join(root, ...relative.split("/")), "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        if (current === ".") {
          break;
        }
        const parent = path.posix.dirname(current);
        current = parent === "" ? "." : parent;
        continue;
      }
      lookup = { reason: `${relative} could not be read` };
      break;
    }
    lookup = readEngines(relative, text);
    break;
  }

  cache.set(normalized, lookup);
  return lookup;
}

function readEngines(file: string, text: string): ManifestLookup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Parser messages can quote manifest text; keep the note free of it.
    return { reason: `${file} is not valid JSON` };
  }
  if (!isRecord(parsed)) {
    return { reason: `${file} is not a JSON object` };
  }
  const engines = parsed.engines;
  const node = isRecord(engines) ? engines.node : undefined;
  if (node === undefined) {
    return {};
  }
  if (typeof node !== "string" || node.trim() === "") {
    return { reason: `engines.node in ${file} is not a non-empty string` };
  }
  const range = node.trim();
  if (semver.validRange(range) === null) {
    return { reason: `engines.node "${bounded(range)}" in ${file} is not a semver range` };
  }
  return { manifest: { file, range } };
}

type VersionRead = { ok: true; version: string } | { ok: false; note: string };

async function resolveVersion(root: string, source: NodeVersionSource): Promise<VersionRead> {
  if (source.dynamic) {
    return { ok: false, note: `dynamic Node version "${bounded(source.value)}" is not evaluated` };
  }
  if (source.kind !== "node-version-file") {
    const version = source.value.trim();
    return version === "" ? { ok: false, note: "empty Node version" } : { ok: true, version };
  }

  const normalized = normalizeDirectory(path.posix.dirname(source.value.replaceAll("\\", "/")));
  const name = source.value.replaceAll("\\", "/").split("/").pop() ?? "";
  if (normalized === undefined) {
    return { ok: false, note: `version file "${bounded(source.value)}" escapes the project root` };
  }
  const relative = normalized === "." ? name : `${normalized}/${name}`;
  let raw: string;
  try {
    raw = await readFile(path.join(root, ...relative.split("/")), "utf8");
  } catch (error) {
    return {
      ok: false,
      note: isNotFound(error)
        ? `version file ${relative} does not exist`
        : `version file ${relative} could not be read`,
    };
  }
  const version = raw.replace(/^\uFEFF/, "").trim();
  return version === ""
    ? { ok: false, note: `version file ${relative} is empty` }
    : { ok: true, version };
}

function mismatchFinding(
  workflow: string,
  source: NodeVersionSource,
  version: string,
  manifest: Manifest,
): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Workflow Node version does not satisfy engines.node",
    message: `Workflow "${workflow}" requests Node ${version}, which does not satisfy engines.node "${manifest.range}" in ${manifest.file}.`,
    location: { file: workflow, line: source.line },
    evidence: {
      workflow,
      nodeVersion: bounded(version),
      kind: source.kind,
      engines: bounded(manifest.range),
      packageJson: manifest.file,
    },
    recommendation: `Use a Node version inside "${manifest.range}" or widen engines.node in ${manifest.file}.`,
  };
}

/** POSIX root-relative directory, "." for the root; undefined when it escapes the root. */
function normalizeDirectory(directory: string): string | undefined {
  if (path.isAbsolute(directory)) {
    return undefined;
  }
  const normalized = path.posix.normalize(directory.replaceAll("\\", "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    return undefined;
  }
  return normalized === "" ? "." : normalized.replace(/\/$/, "");
}

function bounded(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > MAX_EVIDENCE_LENGTH
    ? `${trimmed.slice(0, MAX_EVIDENCE_LENGTH - 3)}...`
    : trimmed;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
