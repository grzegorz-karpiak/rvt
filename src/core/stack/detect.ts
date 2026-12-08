import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createEvidence, sortEvidence } from "./evidence.js";
import { detectApplications } from "./frameworks.js";
import { discoverInfrastructure } from "./infrastructure.js";
import {
  type Language,
  PACKAGE_MANAGER_ORDER,
  type PackageManager,
  type PackageManagerName,
  type StackAmbiguity,
  type StackEvidence,
  type StackModel,
  sortStack,
} from "./model.js";
import { discoverWorkspaces } from "./workspaces.js";

export type StackDetectionCode = "invalid-root" | "unsupported-project";

export type StackDetection =
  | { ok: true; stack: StackModel }
  | { ok: false; code: StackDetectionCode; root: string; message: string; hint: string };

/** Lockfile names grouped by package manager; shared with `RVT-PKG-002`. */
export const LOCKFILES = [
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
] as const satisfies ReadonlyArray<readonly [file: string, manager: PackageManagerName]>;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const ROOT_HINT = "Pass --root pointing to an existing project directory.";

/**
 * Detects the minimal stack needed by `rvt check`: the root workspace, the
 * package manager and the JS/TS languages, each with evidence. It only reads
 * whitelisted files directly under `root`; it never walks the tree and never
 * touches `.env*` files.
 */
export interface StackDetectOptions {
  /** Extra root-relative ignore globs for workspace and infrastructure discovery. */
  ignore?: readonly string[];
}

export async function detectStack(
  inputRoot: string,
  options: StackDetectOptions = {},
): Promise<StackDetection> {
  const inspected = await inspectRoot(inputRoot);
  if (!inspected.ok) {
    return inspected;
  }
  const { root } = inspected;

  const manifest = await readManifest(root);
  if (manifest.kind === "missing") {
    const hasTsconfig = await isFile(path.join(root, "tsconfig.json"));
    return {
      ok: false,
      code: "unsupported-project",
      root,
      message: hasTsconfig
        ? "Found tsconfig.json but no package.json - RVT needs a Node.js project manifest."
        : "No package.json found - this is not a JavaScript or TypeScript project.",
      hint: "Run rvt check from a project root or pass --root <directory>.",
    };
  }

  const value = manifest.kind === "valid" ? manifest.value : undefined;
  const [hasTsconfig, managers, infrastructure] = await Promise.all([
    isFile(path.join(root, "tsconfig.json")),
    detectPackageManagers(root, value),
    discoverInfrastructure(root, options.ignore === undefined ? {} : { ignore: options.ignore }),
  ]);
  const workspaceDiscovery = await discoverWorkspaces(root, {
    ...(options.ignore === undefined ? {} : { ignore: options.ignore }),
    ...(managers.workspaceManager === undefined
      ? {}
      : { packageManager: managers.workspaceManager }),
  });
  const frameworkDetection = await detectApplications(root, workspaceDiscovery.workspaces);

  return {
    ok: true,
    stack: sortStack({
      root,
      packageManagers: managers.packageManagers,
      languages: detectLanguages(value, hasTsconfig),
      workspaces: frameworkDetection.workspaces,
      applications: frameworkDetection.applications,
      infrastructure,
      ambiguity: [
        ...managers.ambiguity,
        ...workspaceDiscovery.ambiguity,
        ...frameworkDetection.ambiguity,
      ],
    }),
  };
}

type RootInspection =
  | { ok: true; root: string }
  | { ok: false; code: "invalid-root"; root: string; message: string; hint: string };

async function inspectRoot(input: string): Promise<RootInspection> {
  const root = path.resolve(input);
  try {
    const info = await stat(root);
    if (!info.isDirectory()) {
      return {
        ok: false,
        code: "invalid-root",
        root,
        message: `Not a directory: ${root}`,
        hint: ROOT_HINT,
      };
    }
  } catch (error) {
    const code = nodeErrorCode(error);
    const reason = code === "ENOENT" || code === "ENOTDIR" ? "does not exist" : "is not accessible";
    return {
      ok: false,
      code: "invalid-root",
      root,
      message: `Root directory ${reason}: ${root}`,
      hint: ROOT_HINT,
    };
  }
  return { ok: true, root };
}

type Manifest =
  { kind: "missing" } | { kind: "invalid" } | { kind: "valid"; value: Record<string, unknown> };

async function readManifest(root: string): Promise<Manifest> {
  let raw: string;
  try {
    raw = await readFile(path.join(root, "package.json"), "utf8");
  } catch (error) {
    if (nodeErrorCode(error) === "ENOENT") {
      return { kind: "missing" };
    }
    throw error;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { kind: "valid", value: parsed as Record<string, unknown> };
    }
  } catch {
    // An unparseable manifest is an RVT-PKG-001 finding, not a detection failure.
  }
  return { kind: "invalid" };
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isFile();
  } catch (error) {
    const code = nodeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

interface PackageManagerDetection {
  packageManagers: PackageManager[];
  workspaceManager?: PackageManagerName;
  ambiguity: StackAmbiguity[];
}

async function detectPackageManagers(
  root: string,
  manifest: Record<string, unknown> | undefined,
): Promise<PackageManagerDetection> {
  const declared = declaredPackageManager(manifest);
  const evidence = new Map<PackageManagerName, StackEvidence[]>();

  if (declared !== undefined) {
    addEvidence(
      evidence,
      declared.name,
      createEvidence("manifest-dependency", "package.json", "packageManager field"),
    );
  }
  for (const [file, manager] of LOCKFILES) {
    if (await isFile(path.join(root, file))) {
      addEvidence(evidence, manager, createEvidence("lockfile", file, `${manager} lockfile`));
    }
  }

  const names = PACKAGE_MANAGER_ORDER.filter((name) => evidence.has(name));
  const packageManagers: PackageManager[] = names.map((name) => {
    const items = sortEvidence(evidence.get(name) ?? []);
    const version = declared !== undefined && declared.name === name ? declared.version : undefined;
    return version === undefined ? { name, evidence: items } : { name, version, evidence: items };
  });

  const [only] = names;
  if (only === undefined) {
    return { packageManagers, ambiguity: [] };
  }
  if (names.length > 1) {
    return {
      packageManagers,
      ambiguity: [
        {
          kind: "package-manager",
          message: `Conflicting package-manager signals: ${names.join(", ")}. Keep one lockfile or remove the stale one.`,
          candidates: [...names],
        },
      ],
    };
  }
  return { packageManagers, workspaceManager: only, ambiguity: [] };
}

function declaredPackageManager(
  manifest: Record<string, unknown> | undefined,
): { name: PackageManagerName; version: string } | undefined {
  const value = manifest?.packageManager;
  if (typeof value !== "string") {
    return undefined;
  }
  const match = /^(npm|pnpm|yarn|bun)@([^+\s]+)/.exec(value);
  const name = match?.[1];
  const version = match?.[2];
  if (name === undefined || version === undefined || !isPackageManagerName(name)) {
    return undefined;
  }
  return { name, version };
}

function isPackageManagerName(value: string): value is PackageManagerName {
  return (PACKAGE_MANAGER_ORDER as readonly string[]).includes(value);
}

function addEvidence(
  evidence: Map<PackageManagerName, StackEvidence[]>,
  manager: PackageManagerName,
  item: StackEvidence,
): void {
  const items = evidence.get(manager);
  if (items === undefined) {
    evidence.set(manager, [item]);
  } else {
    items.push(item);
  }
}

function detectLanguages(
  manifest: Record<string, unknown> | undefined,
  hasTsconfig: boolean,
): Language[] {
  const languages: Language[] = [
    {
      name: "javascript",
      evidence: sortEvidence([
        createEvidence("file-presence", "package.json", "Node.js package manifest"),
      ]),
    },
  ];

  const typescriptEvidence: StackEvidence[] = [];
  if (hasTsconfig) {
    typescriptEvidence.push(
      createEvidence("config-file", "tsconfig.json", "TypeScript project configuration"),
    );
  }
  if (manifest !== undefined && declaresDependency(manifest, "typescript")) {
    typescriptEvidence.push(
      createEvidence("manifest-dependency", "package.json", "typescript dependency"),
    );
  }
  if (typescriptEvidence.length > 0) {
    languages.push({ name: "typescript", evidence: sortEvidence(typescriptEvidence) });
  }
  return languages;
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

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
