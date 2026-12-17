import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  FrameworkNameSchema,
  LanguageNameSchema,
  PACKAGE_MANAGER_ORDER,
  PackageManagerNameSchema,
  type StackModel,
} from "../stack/model.js";

/** Version of the generated inventory document; bump when its shape changes. */
export const INVENTORY_VERSION = 1;
/** Directory (relative to the project root) that holds generated RVT state. */
export const INVENTORY_DIRECTORY = ".rvt";
/** File name of the committed stack inventory inside {@link INVENTORY_DIRECTORY}. */
export const INVENTORY_FILE_NAME = "stack.json";
/** Root-relative POSIX path used in messages and as the diff header. */
export const INVENTORY_DISPLAY_PATH = `${INVENTORY_DIRECTORY}/${INVENTORY_FILE_NAME}`;

/** Location of the inventory for a project root. */
export function inventoryPath(root: string): string {
  return path.join(root, INVENTORY_DIRECTORY, INVENTORY_FILE_NAME);
}

const WorkspaceKindSchema = Type.Union([
  Type.Literal("root"),
  Type.Literal("workspace"),
  Type.Literal("application"),
  Type.Literal("library"),
]);

const ApplicationRuntimeSchema = Type.Union([
  Type.Literal("node"),
  Type.Literal("browser"),
  Type.Literal("unknown"),
]);

export const InventoryPackageManagerSchema = Type.Object(
  {
    name: PackageManagerNameSchema,
    version: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type InventoryPackageManager = Static<typeof InventoryPackageManagerSchema>;

export const InventoryWorkspaceSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    name: Type.Optional(Type.String()),
    kind: WorkspaceKindSchema,
    packageManager: Type.Optional(PackageManagerNameSchema),
  },
  { additionalProperties: false },
);
export type InventoryWorkspace = Static<typeof InventoryWorkspaceSchema>;

export const InventoryApplicationSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    frameworks: Type.Array(FrameworkNameSchema),
    runtime: ApplicationRuntimeSchema,
  },
  { additionalProperties: false },
);
export type InventoryApplication = Static<typeof InventoryApplicationSchema>;

export const InventoryInfrastructureSchema = Type.Object(
  {
    dockerfiles: Type.Array(Type.String()),
    composeFiles: Type.Array(Type.String()),
    githubWorkflows: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);
export type InventoryInfrastructure = Static<typeof InventoryInfrastructureSchema>;

export const InventoryStackSchema = Type.Object(
  {
    languages: Type.Array(LanguageNameSchema),
    packageManagers: Type.Array(InventoryPackageManagerSchema),
    workspaces: Type.Array(InventoryWorkspaceSchema),
    applications: Type.Array(InventoryApplicationSchema),
    infrastructure: InventoryInfrastructureSchema,
  },
  { additionalProperties: false },
);
export type InventoryStack = Static<typeof InventoryStackSchema>;

/**
 * The committed review artifact written by `rvt sync`. It is a deliberately
 * stable projection of the detected stack: no absolute root, no evidence and no
 * ambiguity, so a diff only shows facts a reviewer can act on.
 */
export const InventorySchema = Type.Object(
  {
    version: Type.Literal(INVENTORY_VERSION),
    stack: InventoryStackSchema,
  },
  { additionalProperties: false },
);
export type Inventory = Static<typeof InventorySchema>;

/** Projects a detected stack onto the stable inventory shape, canonically sorted. */
export function toInventory(stack: StackModel): Inventory {
  return {
    version: INVENTORY_VERSION,
    stack: {
      languages: (stack.languages ?? []).map((language) => language.name).sort(compare),
      packageManagers: stack.packageManagers
        .map(toPackageManager)
        .sort((left, right) => managerRank(left.name) - managerRank(right.name)),
      workspaces: stack.workspaces
        .map(toWorkspace)
        .sort((left, right) => compare(left.id, right.id)),
      applications: stack.applications
        .map(toApplication)
        .sort((left, right) => compare(left.id, right.id)),
      infrastructure: {
        dockerfiles: [...stack.infrastructure.dockerfiles].sort(compare),
        composeFiles: [...stack.infrastructure.composeFiles].sort(compare),
        githubWorkflows: [...stack.infrastructure.githubWorkflows].sort(compare),
      },
    },
  };
}

function toPackageManager(manager: StackModel["packageManagers"][number]): InventoryPackageManager {
  return {
    name: manager.name,
    ...(manager.version === undefined ? {} : { version: manager.version }),
  };
}

function toWorkspace(workspace: StackModel["workspaces"][number]): InventoryWorkspace {
  return {
    id: workspace.id,
    ...(workspace.name === undefined ? {} : { name: workspace.name }),
    kind: workspace.kind,
    ...(workspace.packageManager === undefined ? {} : { packageManager: workspace.packageManager }),
  };
}

function toApplication(application: StackModel["applications"][number]): InventoryApplication {
  return {
    id: application.id,
    frameworks: application.frameworks.map((framework) => framework.name).sort(compare),
    runtime: application.runtime,
  };
}

/** Canonical text written to `.rvt/stack.json`: two-space indent, trailing newline. */
export function serializeInventory(inventory: Inventory): string {
  return `${JSON.stringify(inventory, null, 2)}\n`;
}

export type InventoryReadResult =
  | { status: "missing" }
  | { status: "ok"; inventory: Inventory }
  | { status: "corrupt"; reason: string }
  | { status: "error"; message: string };

/**
 * Reads a previous inventory. A missing file is a first generation, invalid
 * content is `corrupt` (the caller warns and regenerates), and a real IO error
 * stays an error so a permission problem is never reported as "nothing there".
 */
export async function readInventory(file: string): Promise<InventoryReadResult> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing" };
    }
    return { status: "error", message: errorMessage(error) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { status: "corrupt", reason: `invalid JSON (${errorMessage(error)})` };
  }
  if (!Value.Check(InventorySchema, parsed)) {
    const first = Value.Errors(InventorySchema, parsed).First();
    const pointer = first === undefined || first.path === "" ? "the document" : first.path;
    const detail = first === undefined ? "schema mismatch" : first.message;
    return {
      status: "corrupt",
      reason: `not a valid inventory v${INVENTORY_VERSION} document (${pointer}: ${detail})`,
    };
  }
  return { status: "ok", inventory: parsed };
}

/** Added, removed and changed entries of one inventory section. */
export interface SectionDiff<T> {
  added: T[];
  removed: T[];
  changed: Array<{ before: T; after: T }>;
}

export interface InventoryDiff {
  packageManagers: SectionDiff<InventoryPackageManager>;
  languages: SectionDiff<Inventory["stack"]["languages"][number]>;
  workspaces: SectionDiff<InventoryWorkspace>;
  applications: SectionDiff<InventoryApplication>;
  infrastructure: {
    dockerfiles: SectionDiff<string>;
    composeFiles: SectionDiff<string>;
    githubWorkflows: SectionDiff<string>;
  };
}

/** Compares a previous inventory (or null for a first generation) with the next one. */
export function diffInventory(before: Inventory | null, after: Inventory): InventoryDiff {
  const previous = before?.stack;
  return {
    packageManagers: diffSection(
      previous?.packageManagers ?? [],
      after.stack.packageManagers,
      (entry) => entry.name,
    ),
    languages: diffSection(previous?.languages ?? [], after.stack.languages, (entry) => entry),
    workspaces: diffSection(
      previous?.workspaces ?? [],
      after.stack.workspaces,
      (entry) => entry.id,
    ),
    applications: diffSection(
      previous?.applications ?? [],
      after.stack.applications,
      (entry) => entry.id,
    ),
    infrastructure: {
      dockerfiles: diffSection(
        previous?.infrastructure.dockerfiles ?? [],
        after.stack.infrastructure.dockerfiles,
        (entry) => entry,
      ),
      composeFiles: diffSection(
        previous?.infrastructure.composeFiles ?? [],
        after.stack.infrastructure.composeFiles,
        (entry) => entry,
      ),
      githubWorkflows: diffSection(
        previous?.infrastructure.githubWorkflows ?? [],
        after.stack.infrastructure.githubWorkflows,
        (entry) => entry,
      ),
    },
  };
}

function diffSection<T>(
  before: readonly T[],
  after: readonly T[],
  key: (entry: T) => string,
): SectionDiff<T> {
  const previous = new Map(
    [...before]
      .sort((left, right) => compare(key(left), key(right)))
      .map((entry) => [key(entry), entry]),
  );
  const next = new Map(
    [...after]
      .sort((left, right) => compare(key(left), key(right)))
      .map((entry) => [key(entry), entry]),
  );
  const added: T[] = [];
  const removed: T[] = [];
  const changed: Array<{ before: T; after: T }> = [];
  for (const [id, entry] of next) {
    const old = previous.get(id);
    if (old === undefined) {
      added.push(entry);
    } else if (!isDeepStrictEqual(old, entry)) {
      changed.push({ before: old, after: entry });
    }
  }
  for (const [id, entry] of previous) {
    if (!next.has(id)) {
      removed.push(entry);
    }
  }
  return { added, removed, changed };
}

export interface InventoryChangeCounts {
  added: number;
  removed: number;
  changed: number;
}

/** Totals across every section, used by the header and the write summary. */
export function countInventoryChanges(diff: InventoryDiff): InventoryChangeCounts {
  const sections: Array<SectionDiff<unknown>> = [
    diff.packageManagers,
    diff.languages,
    diff.workspaces,
    diff.applications,
    diff.infrastructure.dockerfiles,
    diff.infrastructure.composeFiles,
    diff.infrastructure.githubWorkflows,
  ];
  return sections.reduce<InventoryChangeCounts>(
    (counts, section) => ({
      added: counts.added + section.added.length,
      removed: counts.removed + section.removed.length,
      changed: counts.changed + section.changed.length,
    }),
    { added: 0, removed: 0, changed: 0 },
  );
}

/** Human-readable summary such as `2 added, 1 removed, 1 changed` or `no changes`. */
export function summarizeInventoryChanges(counts: InventoryChangeCounts): string {
  const parts = [
    counts.added === 0 ? undefined : `${counts.added} added`,
    counts.removed === 0 ? undefined : `${counts.removed} removed`,
    counts.changed === 0 ? undefined : `${counts.changed} changed`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? "no changes" : parts.join(", ");
}

/**
 * Renders the human diff with `+` (added), `-` (removed) and `~` (changed)
 * lines. Pure: no colors, no I/O; the caller decides where the text goes.
 */
export function renderInventoryDiff(diff: InventoryDiff, file = INVENTORY_DISPLAY_PATH): string {
  const lines = [`${file}: ${summarizeInventoryChanges(countInventoryChanges(diff))}`];

  for (const entry of diff.packageManagers.added)
    lines.push(`+ package manager ${managerLabel(entry)}`);
  for (const entry of diff.packageManagers.removed)
    lines.push(`- package manager ${managerLabel(entry)}`);
  for (const entry of diff.packageManagers.changed) {
    lines.push(
      `~ package manager ${entry.after.name}: ${describeFields(entry.before, entry.after)}`,
    );
  }

  for (const entry of diff.languages.added) lines.push(`+ language ${entry}`);
  for (const entry of diff.languages.removed) lines.push(`- language ${entry}`);

  for (const entry of diff.workspaces.added) lines.push(`+ workspace ${entry.id}`);
  for (const entry of diff.workspaces.removed) lines.push(`- workspace ${entry.id}`);
  for (const entry of diff.workspaces.changed) {
    lines.push(`~ workspace ${entry.after.id}: ${describeFields(entry.before, entry.after)}`);
  }

  for (const entry of diff.applications.added)
    lines.push(`+ application ${applicationLabel(entry)}`);
  for (const entry of diff.applications.removed)
    lines.push(`- application ${applicationLabel(entry)}`);
  for (const entry of diff.applications.changed) {
    lines.push(`~ application ${entry.after.id}: ${describeFields(entry.before, entry.after)}`);
  }

  const infrastructure = [
    ["dockerfile", diff.infrastructure.dockerfiles],
    ["compose file", diff.infrastructure.composeFiles],
    ["GitHub workflow", diff.infrastructure.githubWorkflows],
  ] as const;
  for (const [label, section] of infrastructure) {
    for (const entry of section.added) lines.push(`+ infrastructure ${label} ${entry}`);
    for (const entry of section.removed) lines.push(`- infrastructure ${label} ${entry}`);
  }

  return `${lines.join("\n")}\n`;
}

function managerLabel(manager: InventoryPackageManager): string {
  return manager.version === undefined ? manager.name : `${manager.name}@${manager.version}`;
}

function applicationLabel(application: InventoryApplication): string {
  const frameworks =
    application.frameworks.length === 0 ? "no frameworks" : application.frameworks.join(", ");
  return `${application.id} (${frameworks})`;
}

/** Lists the differing fields of two entries of the same section. */
function describeFields(before: object, after: object): string {
  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort(compare);
  return keys
    .filter((key) => !isDeepStrictEqual(left[key], right[key]))
    .map((key) => `${key} ${formatValue(left[key])} -> ${formatValue(right[key])}`)
    .join(", ");
}

function formatValue(value: unknown): string {
  if (value === undefined) return "none";
  if (Array.isArray(value)) return value.length === 0 ? "none" : value.join(", ");
  return String(value);
}

function managerRank(name: InventoryPackageManager["name"]): number {
  const index = PACKAGE_MANAGER_ORDER.indexOf(name);
  return index === -1 ? PACKAGE_MANAGER_ORDER.length : index;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
