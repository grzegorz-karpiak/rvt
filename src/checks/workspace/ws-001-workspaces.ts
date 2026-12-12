import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { matchesRootedGlob } from "../../core/stack/ignore.js";
import type { WorkspaceNode } from "../../core/stack/model.js";
import { walk } from "../../core/stack/walk.js";
import { manifestWorkspaceGlobs, parsePnpmWorkspaceYaml } from "../../core/stack/workspaces.js";

const RULE_ID = "RVT-WS-001";
const CATEGORY = "workspace";
const SEVERITY = "medium" as const;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/** Evidence lists are capped so a broken monorepo never floods the report. */
const MAX_EVIDENCE_ENTRIES = 10;
const MAX_EVIDENCE_LENGTH = 120;

const PROBLEM_ORDER = [
  "empty-glob",
  "missing-manifest",
  "duplicate-name",
  "dangling-workspace-dependency",
] as const;
type Problem = (typeof PROBLEM_ORDER)[number];

export const ws001WorkspacesRule: RuleDefinition = {
  id: RULE_ID,
  title: "Workspace declaration inconsistency",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks workspace globs, package names and workspace: dependencies of the repository graph.",
  rationale:
    "Workspace globs, package names and workspace: ranges live in different files; no package manager validates them together, and RVT already owns the workspace graph.",
  detection:
    "Expands package.json#workspaces and pnpm-workspace.yaml globs with one pruned walk, then reports dead globs, non-package workspace directories, duplicate names and workspace: dependencies nothing provides.",
  limitations:
    "No catalog resolution, no link:/file: protocols and no negated globs; only the root and workspace manifests are scanned, with the default ignore policy.",
  applicability: { workspaces: true },
  documentationPath: "docs/rules/RVT-WS-001.md",
  since: "0.2.0",
  status: "active",
  run: inspectWorkspaceDeclarations,
};

type ManifestRead = { ok: true; value: Record<string, unknown> } | { ok: false; note: string };

interface WorkspaceGlob {
  glob: string;
  source: string;
}

async function inspectWorkspaceDeclarations(context: RuleContext): Promise<RuleOutcome> {
  const findings: Finding[] = [];
  const notes: string[] = [];
  const manifestCache = new Map<string, ManifestRead>();

  const readCached = async (manifestPath: string): Promise<ManifestRead> => {
    const cached = manifestCache.get(manifestPath);
    if (cached !== undefined) {
      return cached;
    }
    const result = await readManifest(context.root, manifestPath);
    manifestCache.set(manifestPath, result);
    return result;
  };

  const rootManifest = await readCached("package.json");
  if (!rootManifest.ok) {
    notes.push(rootManifest.note);
  }
  const globs = await collectWorkspaceGlobs(
    context.root,
    rootManifest.ok ? rootManifest.value : undefined,
  );
  if (globs.length > 0) {
    findings.push(...(await inspectGlobs(context.root, globs)));
  }

  const nodes = [...context.stack.workspaces].sort((left, right) => compare(left.path, right.path));
  const names = collectNames(nodes);
  findings.push(...duplicateNameFindings(names));

  const provided = new Set(names.keys());
  for (const node of nodes) {
    const manifestPath = packageManifestPath(node.path);
    const manifest = await readCached(manifestPath);
    if (!manifest.ok) {
      notes.push(manifest.note);
      continue;
    }
    findings.push(...danglingWorkspaceFindings(manifestPath, manifest.value, provided));
  }

  findings.sort(compareFindings);
  const uniqueNotes = [...new Set(notes)];
  if (uniqueNotes.length > 0) {
    return { findings, note: uniqueNotes.join("; ") };
  }
  // Nothing declared and nothing to report: the rule does not apply. A root
  // workspace: dependency without a declaration is still a finding.
  if (globs.length === 0 && findings.length === 0) {
    return { findings, notApplicable: "no workspace declaration detected" };
  }
  return { findings };
}

/** Declared globs, deduplicated by pattern; the first source wins. */
async function collectWorkspaceGlobs(
  root: string,
  manifest: Record<string, unknown> | undefined,
): Promise<WorkspaceGlob[]> {
  const declared: WorkspaceGlob[] = manifestWorkspaceGlobs(manifest).map((glob) => ({
    glob,
    source: "package.json",
  }));
  try {
    const content = await readFile(path.join(root, "pnpm-workspace.yaml"), "utf8");
    declared.push(
      ...parsePnpmWorkspaceYaml(content).map((glob) => ({ glob, source: "pnpm-workspace.yaml" })),
    );
  } catch {
    // No pnpm workspace file is a normal repository shape.
  }

  const seen = new Set<string>();
  const unique: WorkspaceGlob[] = [];
  for (const entry of declared) {
    const glob = entry.glob.trim();
    // Negated globs are not expanded by stack discovery either; the rule doc lists it as a limit.
    if (glob === "" || glob.startsWith("!") || seen.has(glob)) {
      continue;
    }
    seen.add(glob);
    unique.push({ glob, source: entry.source });
  }
  return unique;
}

async function inspectGlobs(root: string, globs: readonly WorkspaceGlob[]): Promise<Finding[]> {
  const entries = await walk(root);
  const directories = entries
    .filter((entry) => entry.kind === "directory")
    .map((entry) => entry.path);
  const files = new Set(
    entries.filter((entry) => entry.kind === "file").map((entry) => entry.path),
  );
  const findings: Finding[] = [];

  for (const { glob, source } of globs) {
    const matched = directories.filter((directory) => matchesRootedGlob(glob, directory));
    const withManifest = matched.filter((directory) => files.has(`${directory}/package.json`));
    const withoutManifest = matched.filter((directory) => !files.has(`${directory}/package.json`));

    if (withManifest.length === 0) {
      findings.push(
        globFinding({
          glob,
          source,
          problem: "empty-glob",
          matched: matched.length,
          packages: withoutManifest,
        }),
      );
      continue;
    }
    // Wildcard package globs may match non-package directories by design (packages/*);
    // a literal workspace path without a manifest is always reportable.
    if (!isPackageGlob(glob) && withoutManifest.length > 0) {
      findings.push(
        globFinding({
          glob,
          source,
          problem: "missing-manifest",
          matched: matched.length,
          packages: withoutManifest,
        }),
      );
    }
  }
  return findings;
}

interface GlobFindingInput {
  glob: string;
  source: string;
  problem: "empty-glob" | "missing-manifest";
  matched: number;
  packages: readonly string[];
}

function globFinding(input: GlobFindingInput): Finding {
  const empty = input.problem === "empty-glob";
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: empty
      ? "Workspace glob matches no package manifest"
      : "Workspace directory has no package manifest",
    message: empty
      ? `Workspace glob "${input.glob}" in ${input.source} matches no directory with a package.json.`
      : `Workspace glob "${input.glob}" in ${input.source} matches directories without a package.json: ${boundedList(input.packages)}.`,
    location: { file: input.source },
    evidence: {
      glob: input.glob,
      matched: String(input.matched),
      problem: input.problem,
      packages: boundedList(input.packages),
    },
    recommendation: empty
      ? "Fix or remove the workspace glob, or add the missing package manifest."
      : "Add a package.json to the matched directories or narrow the glob.",
  };
}

/** A glob is a package glob when its last segment has a wildcard (`packages/*`). */
function isPackageGlob(glob: string): boolean {
  const segments = glob.split("/").filter((segment) => segment !== "");
  const last = segments.at(-1) ?? "";
  return last.includes("*") || last.includes("?");
}

function collectNames(nodes: readonly WorkspaceNode[]): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.name === undefined) {
      continue;
    }
    const paths = names.get(node.name) ?? [];
    paths.push(node.path);
    names.set(node.name, paths);
  }
  return names;
}

function duplicateNameFindings(names: ReadonlyMap<string, string[]>): Finding[] {
  const findings: Finding[] = [];
  const entries = [...names.entries()].sort(([left], [right]) => compare(left, right));
  for (const [name, paths] of entries) {
    if (paths.length < 2) {
      continue;
    }
    const sorted = [...paths].sort(compare);
    findings.push({
      ruleId: RULE_ID,
      source: { type: "builtin", id: "rvt-core" },
      severity: SEVERITY,
      category: CATEGORY,
      title: "Duplicate workspace package name",
      message: `Package name "${name}" is declared by ${boundedList(sorted)}.`,
      location: { file: packageManifestPath(sorted[1] ?? sorted[0] ?? ".") },
      evidence: {
        glob: "",
        matched: String(sorted.length),
        problem: "duplicate-name",
        packages: boundedList(sorted.map((directory) => `${name} (${directory})`)),
      },
      recommendation: "Give every workspace package a unique name.",
    });
  }
  return findings;
}

function danglingWorkspaceFindings(
  manifestPath: string,
  manifest: Record<string, unknown>,
  provided: ReadonlySet<string>,
): Finding[] {
  const findings: Finding[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const value = manifest[field];
    if (!isRecord(value)) {
      continue;
    }
    for (const [dependency, specifier] of Object.entries(value)) {
      if (
        typeof specifier !== "string" ||
        !specifier.startsWith("workspace:") ||
        provided.has(dependency)
      ) {
        continue;
      }
      findings.push({
        ruleId: RULE_ID,
        source: { type: "builtin", id: "rvt-core" },
        severity: SEVERITY,
        category: CATEGORY,
        title: "workspace: dependency points to an unknown package",
        message: `${manifestPath} requires "${dependency}" via "${specifier}", but no workspace package provides it.`,
        location: { file: manifestPath },
        evidence: {
          glob: "",
          matched: "1",
          problem: "dangling-workspace-dependency",
          packages: boundedList([dependency]),
        },
        recommendation: "Add the package to the workspace or fix the dependency name.",
      });
    }
  }
  return findings;
}

async function readManifest(root: string, manifestPath: string): Promise<ManifestRead> {
  let raw: string;
  try {
    raw = await readFile(path.resolve(root, manifestPath), "utf8");
  } catch (error) {
    const code = nodeErrorCode(error);
    return { ok: false, note: `cannot read ${manifestPath} (${code ?? "unknown error"})` };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      return { ok: true, value: parsed };
    }
    return { ok: false, note: `${manifestPath} is not a JSON object` };
  } catch {
    // Parser messages can quote manifest text; keep the note free of it.
    return { ok: false, note: `${manifestPath} is not valid JSON` };
  }
}

function packageManifestPath(workspacePath: string): string {
  return path.posix.join(workspacePath, "package.json");
}

/** Deterministic, bounded rendering of a list for evidence and messages. */
function boundedList(items: readonly string[]): string {
  const shown = items.slice(0, MAX_EVIDENCE_ENTRIES);
  const suffix = items.length > MAX_EVIDENCE_ENTRIES ? ", ..." : "";
  const text = `${shown.join(", ")}${suffix}`;
  return text.length > MAX_EVIDENCE_LENGTH ? `${text.slice(0, MAX_EVIDENCE_LENGTH - 3)}...` : text;
}

function compareFindings(left: Finding, right: Finding): number {
  return (
    problemRank(left) - problemRank(right) ||
    compare(evidenceText(left, "glob"), evidenceText(right, "glob")) ||
    compare(evidenceText(left, "packages"), evidenceText(right, "packages")) ||
    compare(left.location?.file ?? "", right.location?.file ?? "")
  );
}

function problemRank(finding: Finding): number {
  const problem = finding.evidence.problem;
  const index = PROBLEM_ORDER.indexOf(problem as Problem);
  return index === -1 ? PROBLEM_ORDER.length : index;
}

function evidenceText(finding: Finding, key: string): string {
  const value = finding.evidence[key];
  return value === undefined ? "" : String(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
