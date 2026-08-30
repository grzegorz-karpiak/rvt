import { normalizeIgnorePatterns } from "./ignore.js";
import type { StackInfrastructure } from "./model.js";
import { walk } from "./walk.js";

export interface InfrastructureDiscoveryOptions {
  /** Extra root-relative ignore globs; the defaults always apply. */
  ignore?: readonly string[];
}

type InfrastructureKind = keyof StackInfrastructure;

const WORKFLOWS_PREFIX = ".github/workflows/";

/**
 * Discovers infrastructure files with the shared walker and ignore policy.
 * Only names and paths are inspected, never file contents; paths are POSIX and
 * every list is sorted with a locale-independent comparator.
 */
export async function discoverInfrastructure(
  root: string,
  options: InfrastructureDiscoveryOptions = {},
): Promise<StackInfrastructure> {
  const entries = await walk(root, {
    ignore: normalizeIgnorePatterns(options.ignore ?? []),
  });
  const infrastructure: StackInfrastructure = {
    dockerfiles: [],
    composeFiles: [],
    githubWorkflows: [],
  };

  for (const entry of entries) {
    if (entry.kind !== "file") {
      continue;
    }
    const kind = classifyInfrastructure(entry.path);
    if (kind !== undefined) {
      infrastructure[kind].push(entry.path);
    }
  }

  infrastructure.dockerfiles.sort(compare);
  infrastructure.composeFiles.sort(compare);
  infrastructure.githubWorkflows.sort(compare);
  return infrastructure;
}

function classifyInfrastructure(relativePath: string): InfrastructureKind | undefined {
  if (relativePath.startsWith(WORKFLOWS_PREFIX)) {
    const workflow = relativePath.slice(WORKFLOWS_PREFIX.length);
    if (/^[^/]+\.(yml|yaml)$/.test(workflow)) {
      return "githubWorkflows";
    }
  }

  const basename = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  if (basename === "Dockerfile" || basename.startsWith("Dockerfile.")) {
    return "dockerfiles";
  }
  if (/^(docker-compose|compose)(\.[^/]+)?\.(yml|yaml)$/.test(basename)) {
    return "composeFiles";
  }
  return undefined;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
