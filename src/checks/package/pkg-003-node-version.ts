import { readFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { toPosixPath } from "../../core/stack/evidence.js";

const RULE_ID = "RVT-PKG-003";
const CATEGORY = "package-metadata";
const SEVERITY = "medium" as const;

/** Evidence values are bounded; never dump a file or range verbatim. */
const MAX_EVIDENCE_LENGTH = 120;

/** First file wins, in this order (check-catalog §RVT-PKG-003). */
const NODE_VERSION_FILES = [".nvmrc", ".node-version"] as const;

export const pkg003NodeVersionRule: RuleDefinition = {
  id: RULE_ID,
  title: "Node version declaration does not satisfy engines.node",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Compares the Node version pinned by .nvmrc or .node-version with the engines.node range of the package.json in the same directory.",
  rationale:
    "A pin that cannot satisfy the declared engine range means one of the two files lies about the supported runtime, so local installs and CI disagree.",
  detection:
    "Reads engines.node and the first of .nvmrc, .node-version in the root and every workspace root; one finding per directory when the two semver ranges do not intersect. Invalid or unsupported ranges produce a note instead.",
  limitations:
    "Does not read .tool-versions, Volta or CI workflow versions (RVT-CI-002 covers workflows), does not inherit engines from a parent directory, and uses .nvmrc when both pin files exist.",
  applicability: { files: ["package.json", ...NODE_VERSION_FILES], workspaces: true },
  documentationPath: "docs/rules/RVT-PKG-003.md",
  since: "0.2.0",
  status: "active",
  run: inspectNodeVersions,
};

async function inspectNodeVersions(context: RuleContext): Promise<RuleOutcome> {
  const directories = [
    ...new Set(context.stack.workspaces.map((workspace) => toPosixPath(workspace.path))),
  ].sort(compare);
  const findings: Finding[] = [];
  const notes: string[] = [];

  for (const directory of directories) {
    const engines = await readEngines(context.root, directory);
    if (!engines.ok) {
      notes.push(engines.note);
      continue;
    }
    const declared = await readDeclaredVersion(context.root, directory);
    if (!declared.ok) {
      notes.push(declared.note);
      continue;
    }
    // Both sides absent is the normal pass: nothing declares a Node version.
    if (engines.range === undefined || declared.version === undefined) {
      continue;
    }
    const finding = evaluate(directory, engines.range, declared);
    if (typeof finding === "string") {
      notes.push(finding);
    } else if (finding !== undefined) {
      findings.push(finding);
    }
  }

  return notes.length === 0 ? { findings } : { findings, note: notes.join("; ") };
}

type EnginesRead = { ok: true; range?: string } | { ok: false; note: string };

async function readEngines(root: string, directory: string): Promise<EnginesRead> {
  const manifestPath = toPosixPath(path.posix.join(directory, "package.json"));
  let raw: string;
  try {
    raw = await readFile(path.resolve(root, directory, "package.json"), "utf8");
  } catch (error) {
    const code = nodeErrorCode(error);
    // No manifest is not a version inconsistency; a workspace may be a pure shell.
    if (code === "ENOENT") {
      return { ok: true };
    }
    return { ok: false, note: `cannot read ${manifestPath} (${code ?? "unknown error"})` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Parser messages can quote manifest text; keep the note free of it.
    return { ok: false, note: `cannot parse ${manifestPath}` };
  }
  if (!isRecord(parsed) || !isRecord(parsed.engines) || parsed.engines.node === undefined) {
    return { ok: true };
  }
  const node = parsed.engines.node;
  if (typeof node !== "string" || node.trim() === "") {
    return { ok: false, note: `engines.node in ${manifestPath} is not a non-empty string` };
  }
  return { ok: true, range: node.trim() };
}

type DeclaredRead = { ok: true; file?: string; version?: string } | { ok: false; note: string };

async function readDeclaredVersion(root: string, directory: string): Promise<DeclaredRead> {
  for (const name of NODE_VERSION_FILES) {
    const file = toPosixPath(path.posix.join(directory, name));
    let raw: string;
    try {
      raw = await readFile(path.resolve(root, directory, name), "utf8");
    } catch (error) {
      const code = nodeErrorCode(error);
      if (code === "ENOENT") {
        continue;
      }
      return { ok: false, note: `cannot read ${file} (${code ?? "unknown error"})` };
    }
    const version = raw.replace(/^\uFEFF/, "").trim();
    if (version === "") {
      return { ok: false, note: `${file} is empty` };
    }
    return { ok: true, file, version };
  }
  return { ok: true };
}

/**
 * Returns a finding for a mismatch, a note string for ranges `semver` cannot
 * evaluate, or `undefined` when the ranges intersect.
 */
function evaluate(
  directory: string,
  engines: string,
  declared: { file?: string; version?: string },
): Finding | string | undefined {
  const declaredFile = declared.file ?? "package.json";
  const declaredVersion = declared.version ?? "";
  const enginesRange = semver.validRange(engines);
  if (enginesRange === null) {
    return `unsupported engines.node range "${bounded(engines)}" in ${toPosixPath(path.posix.join(directory, "package.json"))}`;
  }
  const pinRange = semver.validRange(declaredVersion);
  if (pinRange === null) {
    return `unsupported Node version "${bounded(declaredVersion)}" in ${declaredFile}`;
  }
  if (semver.intersects(enginesRange, pinRange, { includePrerelease: false })) {
    return undefined;
  }
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Node version declaration does not satisfy engines.node",
    message: `${declaredFile} declares Node ${declaredVersion}, which does not satisfy engines.node "${engines}".`,
    location: { file: declaredFile },
    evidence: {
      engines: bounded(engines),
      declaredFile: bounded(declaredFile),
      declaredVersion: bounded(declaredVersion),
      satisfies: false,
    },
    recommendation: "Align the version pin with engines.node or widen the engines range.",
  };
}

function bounded(value: string): string {
  return value.length > MAX_EVIDENCE_LENGTH
    ? `${value.slice(0, MAX_EVIDENCE_LENGTH - 3)}...`
    : value;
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
