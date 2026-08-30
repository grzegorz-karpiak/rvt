import { type Static, Type } from "@sinclair/typebox";
import { sortEvidence } from "./evidence.js";

/**
 * Evidence that justifies a detection. `detail` is safe text: it never carries
 * values from `.env*` or other secret-bearing files (architecture-plan §2.4).
 */
export const StackEvidenceSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("manifest-dependency"),
      Type.Literal("config-file"),
      Type.Literal("lockfile"),
      Type.Literal("workspace-glob"),
      Type.Literal("tool-config"),
      Type.Literal("file-presence"),
    ]),
    path: Type.String({ minLength: 1 }),
    detail: Type.String(),
  },
  { additionalProperties: false },
);
export type StackEvidence = Static<typeof StackEvidenceSchema>;

export const PackageManagerNameSchema = Type.Union([
  Type.Literal("npm"),
  Type.Literal("pnpm"),
  Type.Literal("yarn"),
  Type.Literal("bun"),
]);
export type PackageManagerName = Static<typeof PackageManagerNameSchema>;

export const PackageManagerSchema = Type.Object(
  {
    name: PackageManagerNameSchema,
    version: Type.Optional(Type.String()),
    evidence: Type.Array(StackEvidenceSchema),
  },
  { additionalProperties: false },
);
export type PackageManager = Static<typeof PackageManagerSchema>;

export const LanguageNameSchema = Type.Union([
  Type.Literal("javascript"),
  Type.Literal("typescript"),
]);
export type LanguageName = Static<typeof LanguageNameSchema>;

export const LanguageSchema = Type.Object(
  {
    name: LanguageNameSchema,
    evidence: Type.Array(StackEvidenceSchema),
  },
  { additionalProperties: false },
);
export type Language = Static<typeof LanguageSchema>;

export const WorkspaceNodeSchema = Type.Object(
  {
    /** Stable id: posix relative path, "." for the repository root. */
    id: Type.String({ minLength: 1 }),
    name: Type.Optional(Type.String()),
    path: Type.String({ minLength: 1 }),
    kind: Type.Union([
      Type.Literal("root"),
      Type.Literal("workspace"),
      Type.Literal("application"),
      Type.Literal("library"),
    ]),
    packageManager: Type.Optional(PackageManagerNameSchema),
  },
  { additionalProperties: false },
);
export type WorkspaceNode = Static<typeof WorkspaceNodeSchema>;

export const FrameworkNameSchema = Type.Union([
  Type.Literal("next"),
  Type.Literal("react"),
  Type.Literal("nestjs"),
  Type.Literal("vue"),
  Type.Literal("vite"),
  Type.Literal("fastify"),
  Type.Literal("express"),
]);
export type FrameworkName = Static<typeof FrameworkNameSchema>;

export const ApplicationFrameworkSchema = Type.Object(
  {
    name: FrameworkNameSchema,
    evidence: Type.Array(StackEvidenceSchema),
  },
  { additionalProperties: false },
);
export type ApplicationFramework = Static<typeof ApplicationFrameworkSchema>;

export const ApplicationNodeSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    workspaceId: Type.String({ minLength: 1 }),
    frameworks: Type.Array(ApplicationFrameworkSchema),
    runtime: Type.Union([Type.Literal("node"), Type.Literal("browser"), Type.Literal("unknown")]),
  },
  { additionalProperties: false },
);
export type ApplicationNode = Static<typeof ApplicationNodeSchema>;

export const StackInfrastructureSchema = Type.Object(
  {
    dockerfiles: Type.Array(Type.String()),
    composeFiles: Type.Array(Type.String()),
    githubWorkflows: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);
export type StackInfrastructure = Static<typeof StackInfrastructureSchema>;

export const StackAmbiguitySchema = Type.Object(
  {
    kind: Type.String({ minLength: 1 }),
    message: Type.String({ minLength: 1 }),
    candidates: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);
export type StackAmbiguity = Static<typeof StackAmbiguitySchema>;

/** Detected stack. The repository root is always workspace node 0. */
export const StackModelSchema = Type.Object(
  {
    root: Type.String({ minLength: 1 }),
    packageManagers: Type.Array(PackageManagerSchema),
    /** Additive optional field: envelopes without it stay valid. */
    languages: Type.Optional(Type.Array(LanguageSchema)),
    workspaces: Type.Array(WorkspaceNodeSchema),
    applications: Type.Array(ApplicationNodeSchema),
    infrastructure: StackInfrastructureSchema,
    ambiguity: Type.Array(StackAmbiguitySchema),
  },
  { additionalProperties: false },
);
export type StackModel = Static<typeof StackModelSchema>;

/** Canonical package-manager order shared by detection and serialization. */
export const PACKAGE_MANAGER_ORDER = [
  "npm",
  "pnpm",
  "yarn",
  "bun",
] as const satisfies readonly PackageManagerName[];

/**
 * Returns a canonical copy of the stack: every array is stable-sorted and every
 * nested evidence list re-ordered, so two detections of the same tree serialize
 * to identical JSON. The input is never mutated and the contract shape is kept.
 */
export function sortStack(stack: StackModel): StackModel {
  const languages =
    stack.languages === undefined
      ? undefined
      : stack.languages
          .map((entry) => ({ ...entry, evidence: sortEvidence(entry.evidence) }))
          .sort((left, right) => compare(left.name, right.name));

  return {
    ...stack,
    packageManagers: stack.packageManagers
      .map((entry) => ({ ...entry, evidence: sortEvidence(entry.evidence) }))
      .sort((left, right) => managerRank(left.name) - managerRank(right.name)),
    ...(languages === undefined ? {} : { languages }),
    workspaces: [...stack.workspaces].sort((left, right) => compare(left.id, right.id)),
    applications: stack.applications
      .map((entry) => ({
        ...entry,
        frameworks: entry.frameworks
          .map((framework) => ({ ...framework, evidence: sortEvidence(framework.evidence) }))
          .sort((left, right) => compare(left.name, right.name)),
      }))
      .sort((left, right) => compare(left.id, right.id)),
    infrastructure: {
      dockerfiles: [...stack.infrastructure.dockerfiles].sort(compare),
      composeFiles: [...stack.infrastructure.composeFiles].sort(compare),
      githubWorkflows: [...stack.infrastructure.githubWorkflows].sort(compare),
    },
    ambiguity: stack.ambiguity
      .map((entry) => ({ ...entry, candidates: [...entry.candidates] }))
      .sort(
        (left, right) =>
          compare(left.kind, right.kind) ||
          compare(left.message, right.message) ||
          compare(left.candidates.join("\n"), right.candidates.join("\n")),
      ),
  };
}

function managerRank(name: PackageManagerName): number {
  const index = PACKAGE_MANAGER_ORDER.indexOf(name);
  return index === -1 ? PACKAGE_MANAGER_ORDER.length : index;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
