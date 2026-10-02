import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createEvidence, sortEvidence } from "./evidence.js";
import type {
  ApplicationFramework,
  ApplicationNode,
  FrameworkName,
  StackAmbiguity,
  StackEvidence,
  WorkspaceNode,
} from "./model.js";

export interface FrameworkDetection {
  /** Workspace kinds refined: non-root workspaces become application or library. */
  workspaces: WorkspaceNode[];
  applications: ApplicationNode[];
  ambiguity: StackAmbiguity[];
}

interface FrameworkSignal {
  name: FrameworkName;
  /** Any declared dependency turns the signal on. */
  dependencies: readonly string[];
  /** Any existing config file turns the signal on. */
  configFiles: readonly string[];
  runtime: "node" | "browser";
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const FRAMEWORK_SIGNALS: readonly FrameworkSignal[] = [
  {
    name: "next",
    dependencies: ["next"],
    configFiles: ["next.config.js", "next.config.mjs", "next.config.ts"],
    runtime: "browser",
  },
  { name: "react", dependencies: ["react"], configFiles: [], runtime: "browser" },
  {
    name: "nestjs",
    dependencies: ["@nestjs/core"],
    configFiles: ["nest-cli.json"],
    runtime: "node",
  },
  { name: "vue", dependencies: ["vue"], configFiles: [], runtime: "browser" },
  {
    name: "vite",
    dependencies: ["vite"],
    configFiles: ["vite.config.js", "vite.config.mjs", "vite.config.ts"],
    runtime: "browser",
  },
  { name: "fastify", dependencies: ["fastify"], configFiles: [], runtime: "node" },
  { name: "express", dependencies: ["express"], configFiles: [], runtime: "node" },
];

/**
 * Detects frameworks per workspace from manifest dependencies and config files,
 * records their evidence and reports conflicts instead of forcing one answer.
 */
export async function detectApplications(
  root: string,
  workspaces: readonly WorkspaceNode[],
): Promise<FrameworkDetection> {
  const refined: WorkspaceNode[] = [];
  const applications: ApplicationNode[] = [];
  const ambiguity: StackAmbiguity[] = [];

  for (const workspace of workspaces) {
    const manifestPath = relativeJoin(workspace.path, "package.json");
    const manifest = await readJsonObject(path.join(root, manifestPath));
    const frameworks = await detectFrameworks(root, workspace.path, manifest);

    if (workspace.kind !== "root") {
      refined.push({ ...workspace, kind: frameworks.length > 0 ? "application" : "library" });
    } else {
      refined.push(workspace);
    }

    if (frameworks.length === 0) {
      continue;
    }
    const names = frameworks.map((framework) => framework.name);
    const runtime = detectRuntime(names);
    if (runtime.kind === "ambiguous") {
      ambiguity.push(runtime.ambiguity);
    }
    if (names.includes("react") && names.includes("vue")) {
      ambiguity.push({
        kind: "framework-conflict",
        message: `Both React and Vue are declared in ${manifestPath}; keep one UI framework.`,
        candidates: ["react", "vue"],
      });
    }
    applications.push({
      id: workspace.id,
      workspaceId: workspace.id,
      frameworks,
      runtime: runtime.value,
    });
  }

  applications.sort((left, right) => compare(left.id, right.id));
  return { workspaces: refined, applications, ambiguity };
}

function detectRuntime(
  names: readonly FrameworkName[],
):
  | { kind: "resolved"; value: ApplicationNode["runtime"] }
  | { kind: "ambiguous"; value: "unknown"; ambiguity: StackAmbiguity } {
  const runtimes = new Set(
    names.map((name) => FRAMEWORK_SIGNALS.find((signal) => signal.name === name)?.runtime),
  );
  if (runtimes.size <= 1) {
    const [only] = runtimes;
    if (only === "node" || only === "browser") {
      return { kind: "resolved", value: only };
    }
    return { kind: "resolved", value: "unknown" };
  }
  return {
    kind: "ambiguous",
    value: "unknown",
    ambiguity: {
      kind: "framework-runtime",
      message: `Frameworks with different runtimes: ${[...runtimes]
        .filter((item) => item !== undefined)
        .sort()
        .join(", ")}.`,
      candidates: names.filter((name) => {
        const runtime = FRAMEWORK_SIGNALS.find((signal) => signal.name === name)?.runtime;
        return runtime !== undefined;
      }),
    },
  };
}

async function detectFrameworks(
  root: string,
  workspacePath: string,
  manifest: Record<string, unknown> | undefined,
): Promise<ApplicationFramework[]> {
  const frameworks: ApplicationFramework[] = [];
  for (const signal of FRAMEWORK_SIGNALS) {
    const evidence: StackEvidence[] = [];
    if (manifest !== undefined) {
      const manifestPath = relativeJoin(workspacePath, "package.json");
      for (const dependency of signal.dependencies) {
        if (declaresDependency(manifest, dependency)) {
          evidence.push(
            createEvidence("manifest-dependency", manifestPath, `${dependency} dependency`),
          );
        }
      }
    }
    for (const configFile of signal.configFiles) {
      if (await isFile(path.join(root, workspacePath, configFile))) {
        evidence.push(
          createEvidence(
            "config-file",
            relativeJoin(workspacePath, configFile),
            `${signal.name} configuration`,
          ),
        );
      }
    }
    if (evidence.length > 0) {
      frameworks.push({ name: signal.name, evidence: sortEvidence(evidence) });
    }
  }
  frameworks.sort((left, right) => compare(left.name, right.name));
  return frameworks;
}

function declaresDependency(manifest: Record<string, unknown>, dependency: string): boolean {
  return DEPENDENCY_FIELDS.some((field) => {
    const value = manifest[field];
    return (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.hasOwn(value, dependency)
    );
  });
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
    // An unparseable manifest is an RVT-PKG-001 finding, not a detection failure.
  }
  return undefined;
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}

function relativeJoin(base: string, name: string): string {
  return base === "." || base === "" ? name : `${base}/${name}`;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
