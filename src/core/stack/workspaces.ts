import { readFile } from "node:fs/promises";
import path from "node:path";
import { matchesRootedGlob, normalizeIgnorePatterns } from "./ignore.js";
import type { PackageManagerName, StackAmbiguity, WorkspaceNode } from "./model.js";
import { walk } from "./walk.js";

export interface WorkspaceDiscoveryOptions {
  /** Extra root-relative ignore globs; the defaults always apply. */
  ignore?: readonly string[];
  /** Effective package manager, assigned to every node when unambiguous. */
  packageManager?: PackageManagerName;
}

export interface WorkspaceDiscovery {
  /** Root node first, then workspaces sorted by id. */
  workspaces: WorkspaceNode[];
  ambiguity: StackAmbiguity[];
}

interface WorkspaceSource {
  file: string;
  globs: string[];
}

/**
 * Discovers the root node and workspace packages from `pnpm-workspace.yaml` and
 * `package.json#workspaces` (npm, Yarn and Bun all use the latter). A matched
 * directory joins only when it contains a `package.json`; ignored trees are
 * never walked. Conflicting sources produce an ambiguity record and all globs
 * are still applied, so nothing is silently dropped.
 */
export async function discoverWorkspaces(
  root: string,
  options: WorkspaceDiscoveryOptions = {},
): Promise<WorkspaceDiscovery> {
  const manifest = await readJsonObject(path.join(root, "package.json"));
  const sources: WorkspaceSource[] = [];

  const pnpmGlobs = await readPnpmWorkspaceGlobs(path.join(root, "pnpm-workspace.yaml"));
  if (pnpmGlobs !== undefined && pnpmGlobs.length > 0) {
    sources.push({ file: "pnpm-workspace.yaml", globs: pnpmGlobs });
  }
  const manifestGlobs = manifestWorkspaceGlobs(manifest);
  if (manifestGlobs.length > 0) {
    sources.push({ file: "package.json", globs: manifestGlobs });
  }

  const ambiguity: StackAmbiguity[] = [];
  const globs = new Set<string>();
  for (const source of sources) {
    for (const glob of source.globs) {
      globs.add(glob);
    }
  }
  if (sources.length > 1) {
    const distinct = new Set(sources.map((source) => [...source.globs].sort().join("\n")));
    if (distinct.size > 1) {
      ambiguity.push({
        kind: "workspace-sources",
        message: `Conflicting workspace globs in ${sources.map((source) => source.file).join(" and ")}; all globs are applied. Keep one source or align them.`,
        candidates: sources.map((source) => source.file),
      });
    }
  }

  const workspaces: WorkspaceNode[] = [rootWorkspace(manifest, options.packageManager)];
  if (globs.size > 0) {
    const entries = await walk(root, { ignore: normalizeIgnorePatterns(options.ignore ?? []) });
    const patterns = [...globs].sort();
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.kind !== "directory" || seen.has(entry.path)) {
        continue;
      }
      if (!patterns.some((pattern) => matchesRootedGlob(pattern, entry.path))) {
        continue;
      }
      const workspaceManifest = await readJsonObject(path.join(root, entry.path, "package.json"));
      if (workspaceManifest === undefined) {
        continue;
      }
      seen.add(entry.path);
      workspaces.push(workspaceNode(entry.path, workspaceManifest, options.packageManager));
    }
  }

  workspaces.sort((left, right) => compare(left.id, right.id));
  return { workspaces, ambiguity };
}

/** Parses the `packages:` sequence of a `pnpm-workspace.yaml` (no YAML dependency). */
export function parsePnpmWorkspaceYaml(content: string): string[] {
  const globs: string[] = [];
  let inPackages = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "");
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    if (!inPackages) {
      inPackages = /^packages:\s*$/.test(trimmed);
      continue;
    }
    const item = /^\s*-\s*(.+)$/.exec(line);
    const value = item?.[1];
    if (value !== undefined) {
      globs.push(unquote(value.trim()));
    } else if (/^\S/.test(line)) {
      inPackages = false;
    }
  }
  return globs;
}

/** Workspace globs from `package.json#workspaces` (array or `{ packages }`). */
export function manifestWorkspaceGlobs(manifest: Record<string, unknown> | undefined): string[] {
  const value = manifest?.workspaces;
  const packages = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as { packages?: unknown }).packages
      : undefined;
  if (!Array.isArray(packages)) {
    return [];
  }
  return packages.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

async function readPnpmWorkspaceGlobs(file: string): Promise<string[] | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  return parsePnpmWorkspaceYaml(raw);
}

async function readJsonObject(file: string): Promise<Record<string, unknown> | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // An unparseable manifest is an RVT-PKG-001 finding, not a discovery failure.
  }
  return undefined;
}

function rootWorkspace(
  manifest: Record<string, unknown> | undefined,
  packageManager: PackageManagerName | undefined,
): WorkspaceNode {
  return node(".", "root", manifest, packageManager);
}

function workspaceNode(
  id: string,
  manifest: Record<string, unknown>,
  packageManager: PackageManagerName | undefined,
): WorkspaceNode {
  return node(id, "workspace", manifest, packageManager);
}

function node(
  id: string,
  kind: WorkspaceNode["kind"],
  manifest: Record<string, unknown> | undefined,
  packageManager: PackageManagerName | undefined,
): WorkspaceNode {
  const rawName = manifest?.name;
  const name = typeof rawName === "string" && rawName.trim() !== "" ? rawName : undefined;
  return {
    id,
    ...(name === undefined ? {} : { name }),
    path: id,
    kind,
    ...(packageManager === undefined ? {} : { packageManager }),
  };
}

function unquote(value: string): string {
  const quote = value.charAt(0);
  if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) {
    return value.slice(1, -1);
  }
  return value;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
