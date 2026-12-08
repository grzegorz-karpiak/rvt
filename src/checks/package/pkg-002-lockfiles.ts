import { readdir } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { LOCKFILES } from "../../core/stack/detect.js";
import { toPosixPath } from "../../core/stack/evidence.js";
import { PACKAGE_MANAGER_ORDER, type PackageManagerName } from "../../core/stack/model.js";

const RULE_ID = "RVT-PKG-002";
const CATEGORY = "package-metadata";
const SEVERITY = "high" as const;

/** Evidence values are bounded; never dump a directory listing. */
const MAX_EVIDENCE_LENGTH = 120;

const LOCKFILE_MANAGERS: ReadonlyMap<string, PackageManagerName> = new Map(LOCKFILES);

export const pkg002LockfilesRule: RuleDefinition = {
  id: RULE_ID,
  title: "Conflicting package-manager lockfiles",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Detects root or workspace directories that contain lockfiles from more than one package manager (npm, pnpm, Yarn, Bun).",
  rationale:
    "Two lockfiles in one directory make installs non-deterministic: whichever tool runs last rewrites the dependency tree the other one never sees.",
  detection:
    "Reads the known lockfile names in the root and every workspace root; one high finding per directory with lockfiles from more than one manager. Different managers in different directories produce a note instead.",
  limitations:
    "Does not inspect lockfile contents or freshness, does not compare lockfiles with the packageManager field, and does not scan nested directories that are not workspace roots.",
  applicability: { files: LOCKFILES.map(([file]) => file), workspaces: true },
  documentationPath: "docs/rules/RVT-PKG-002.md",
  since: "0.2.0",
  status: "active",
  run: inspectLockfiles,
};

interface DirectoryLockfiles {
  directory: string;
  lockfiles: string[];
  managers: PackageManagerName[];
}

async function inspectLockfiles(context: RuleContext): Promise<RuleOutcome> {
  const directories = [
    ...new Set(context.stack.workspaces.map((workspace) => toPosixPath(workspace.path))),
  ].sort(compare);
  const findings: Finding[] = [];
  const notes: string[] = [];
  const located: DirectoryLockfiles[] = [];

  for (const directory of directories) {
    const listing = await listLockfiles(context.root, directory);
    if (!listing.ok) {
      notes.push(`cannot read ${directory} (${listing.code})`);
      continue;
    }
    if (listing.lockfiles.length === 0) {
      continue;
    }
    const managers = PACKAGE_MANAGER_ORDER.filter((manager) =>
      listing.lockfiles.some((file) => LOCKFILE_MANAGERS.get(file) === manager),
    );
    located.push({ directory, lockfiles: listing.lockfiles, managers });
    if (managers.length > 1) {
      findings.push(conflictFinding(directory, listing.lockfiles, managers));
    }
  }

  // Different directories with different managers can be an intentional
  // polyglot monorepo, so it is uncertainty (a note), never a finding.
  if (findings.length === 0 && new Set(located.flatMap((entry) => entry.managers)).size > 1) {
    notes.push(crossDirectoryNote(located));
  }

  return notes.length === 0 ? { findings } : { findings, note: notes.join("; ") };
}

type LockfileListing = { ok: true; lockfiles: string[] } | { ok: false; code: string };

async function listLockfiles(root: string, directory: string): Promise<LockfileListing> {
  try {
    const entries = await readdir(path.resolve(root, directory), { withFileTypes: true });
    const lockfiles = entries
      .filter((entry) => entry.isFile() && LOCKFILE_MANAGERS.has(entry.name))
      .map((entry) => entry.name)
      .sort(compare);
    return { ok: true, lockfiles };
  } catch (error) {
    return { ok: false, code: nodeErrorCode(error) ?? "unknown error" };
  }
}

function conflictFinding(
  directory: string,
  lockfiles: readonly string[],
  managers: readonly PackageManagerName[],
): Finding {
  const lockfileList = lockfiles.join(", ");
  const managerList = managers.join(", ");
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Conflicting package-manager lockfiles",
    message: `Lockfiles from multiple package managers (${managerList}): ${lockfileList}.`,
    location: { file: directory },
    evidence: {
      directory: bounded(directory),
      lockfiles: bounded(lockfileList),
      packageManagers: bounded(managerList),
    },
    recommendation: "Keep one package manager and remove the stale lockfile(s).",
  };
}

function crossDirectoryNote(entries: readonly DirectoryLockfiles[]): string {
  const parts = entries.map((entry) => {
    const managers = entry.managers
      .map((manager) => {
        const files = entry.lockfiles.filter((file) => LOCKFILE_MANAGERS.get(file) === manager);
        return `${manager} (${files.join(", ")})`;
      })
      .join(", ");
    return `${entry.directory}: ${managers}`;
  });
  return `lockfiles from different package managers in different directories: ${parts.join("; ")}`;
}

function bounded(value: string): string {
  return value.length > MAX_EVIDENCE_LENGTH
    ? `${value.slice(0, MAX_EVIDENCE_LENGTH - 3)}...`
    : value;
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
