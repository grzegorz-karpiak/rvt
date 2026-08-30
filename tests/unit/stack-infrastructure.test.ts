import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { detectStack, type StackDetection } from "../../src/core/stack/detect.js";
import { discoverInfrastructure } from "../../src/core/stack/infrastructure.js";
import {
  type StackEvidence,
  type StackModel,
  StackModelSchema,
  sortStack,
} from "../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = path.join(repoRoot, "fixtures");
const monorepo = path.join(fixtures, "monorepo-pnpm");

const tempDirs: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-infrastructure-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function stackOf(detection: StackDetection): StackModel {
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return detection.stack;
}

function evidence(
  evidencePath: string,
  kind: StackEvidence["kind"],
  detail: string,
): StackEvidence {
  return { kind, path: evidencePath, detail };
}

describe("discoverInfrastructure on fixtures/monorepo-pnpm", () => {
  it("finds the Dockerfile, Compose file and GitHub workflow", async () => {
    expect(await discoverInfrastructure(monorepo)).toEqual({
      dockerfiles: ["Dockerfile"],
      composeFiles: ["compose.yaml"],
      githubWorkflows: [".github/workflows/ci.yml"],
    });
  });
});

describe("discoverInfrastructure classification", () => {
  it("classifies Dockerfile, Compose and workflow variants", async () => {
    const root = await project({
      Dockerfile: "",
      "services/api/Dockerfile.dev": "",
      "docker-compose.yml": "",
      "docker-compose.override.yaml": "",
      "compose.prod.yaml": "",
      "compose.txt": "",
      ".github/workflows/ci.yml": "",
      ".github/workflows/release.yaml": "",
      ".github/workflows/compose.yaml": "",
      ".github/workflows/nested/deep.yml": "",
      ".github/workflows/notes.md": "",
    });

    expect(await discoverInfrastructure(root)).toEqual({
      dockerfiles: ["Dockerfile", "services/api/Dockerfile.dev"],
      composeFiles: ["compose.prod.yaml", "docker-compose.override.yaml", "docker-compose.yml"],
      githubWorkflows: [
        ".github/workflows/ci.yml",
        ".github/workflows/compose.yaml",
        ".github/workflows/release.yaml",
      ],
    });
  });

  it("never enters ignored directories", async () => {
    const root = await project({
      Dockerfile: "",
      "node_modules/pkg/Dockerfile": "",
      "dist/compose.yaml": "",
      ".git/workflows/ci.yml": "",
    });

    expect(await discoverInfrastructure(root)).toEqual({
      dockerfiles: ["Dockerfile"],
      composeFiles: [],
      githubWorkflows: [],
    });
  });

  it("applies user ignore globs", async () => {
    const root = await project({
      Dockerfile: "",
      "apps/web/Dockerfile": "",
      "deploy/Dockerfile": "",
      "deploy/compose.yaml": "",
    });

    const infrastructure = await discoverInfrastructure(root, { ignore: ["deploy"] });

    expect(infrastructure.dockerfiles).toEqual(["Dockerfile", "apps/web/Dockerfile"]);
    expect(infrastructure.composeFiles).toEqual([]);
  });

  it("sorts POSIX paths independently of creation order", async () => {
    const root = await project({
      "z/Dockerfile": "",
      "a/Dockerfile": "",
      "m/nested/Dockerfile": "",
    });

    expect((await discoverInfrastructure(root)).dockerfiles).toEqual([
      "a/Dockerfile",
      "m/nested/Dockerfile",
      "z/Dockerfile",
    ]);
  });
});

describe("detectStack with infrastructure", () => {
  it("carries discovered infrastructure into a contract-valid, stable stack", async () => {
    const detection = await detectStack(monorepo);
    const stack = stackOf(detection);

    expect(Value.Check(StackModelSchema, stack)).toBe(true);
    expect(stack.infrastructure).toEqual({
      dockerfiles: ["Dockerfile"],
      composeFiles: ["compose.yaml"],
      githubWorkflows: [".github/workflows/ci.yml"],
    });
    expect(JSON.stringify(await detectStack(monorepo))).toBe(JSON.stringify(detection));
  });
});

describe("sortStack", () => {
  const shuffled: StackModel = {
    root: "/repo",
    packageManagers: [
      { name: "yarn", evidence: [evidence("yarn.lock", "lockfile", "yarn lockfile")] },
      {
        name: "npm",
        evidence: [evidence("package.json", "manifest-dependency", "packageManager field")],
      },
    ],
    languages: [
      { name: "typescript", evidence: [evidence("tsconfig.json", "config-file", "tsconfig")] },
      { name: "javascript", evidence: [evidence("package.json", "file-presence", "manifest")] },
    ],
    workspaces: [
      { id: "apps/web", path: "apps/web", kind: "application", packageManager: "npm" },
      { id: ".", path: ".", kind: "root", packageManager: "npm" },
    ],
    applications: [
      {
        id: "apps/web",
        workspaceId: "apps/web",
        frameworks: [
          { name: "vue", evidence: [evidence("package.json", "manifest-dependency", "vue")] },
          { name: "next", evidence: [evidence("next.config.mjs", "config-file", "next config")] },
        ],
        runtime: "browser",
      },
    ],
    infrastructure: {
      dockerfiles: ["services/api/Dockerfile", "Dockerfile"],
      composeFiles: ["docker-compose.yml", "compose.yaml"],
      githubWorkflows: [".github/workflows/release.yaml", ".github/workflows/ci.yml"],
    },
    ambiguity: [
      { kind: "workspace-sources", message: "b", candidates: ["package.json"] },
      { kind: "package-manager", message: "a", candidates: ["pnpm", "npm"] },
    ],
  };

  it("canonicalizes every array without mutating the input", () => {
    const sorted = sortStack(shuffled);

    expect(sorted.packageManagers.map((entry) => entry.name)).toEqual(["npm", "yarn"]);
    expect(sorted.languages?.map((entry) => entry.name)).toEqual(["javascript", "typescript"]);
    expect(sorted.workspaces.map((entry) => entry.id)).toEqual([".", "apps/web"]);
    expect(sorted.applications[0]?.frameworks.map((entry) => entry.name)).toEqual(["next", "vue"]);
    expect(sorted.infrastructure).toEqual({
      dockerfiles: ["Dockerfile", "services/api/Dockerfile"],
      composeFiles: ["compose.yaml", "docker-compose.yml"],
      githubWorkflows: [".github/workflows/ci.yml", ".github/workflows/release.yaml"],
    });
    expect(sorted.ambiguity.map((entry) => entry.kind)).toEqual([
      "package-manager",
      "workspace-sources",
    ]);

    expect(shuffled.infrastructure.dockerfiles).toEqual(["services/api/Dockerfile", "Dockerfile"]);
    expect(shuffled.packageManagers.map((entry) => entry.name)).toEqual(["yarn", "npm"]);
  });

  it("is idempotent", () => {
    const once = sortStack(shuffled);
    expect(sortStack(once)).toEqual(once);
  });
});
