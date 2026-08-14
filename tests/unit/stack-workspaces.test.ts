import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverWorkspaces,
  parsePnpmWorkspaceYaml,
} from "../../src/core/stack/workspaces.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const monorepo = path.join(repoRoot, "fixtures", "monorepo-pnpm");

const tempDirs: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-workspaces-"));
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

const json = (value: unknown): string => JSON.stringify(value, null, 2);

describe("discoverWorkspaces on fixtures/monorepo-pnpm", () => {
  it("reads pnpm-workspace.yaml and keeps only directories with a manifest", async () => {
    const discovery = await discoverWorkspaces(monorepo, { packageManager: "pnpm" });

    expect(discovery.workspaces.map((workspace) => workspace.id)).toEqual([
      ".",
      "apps/api",
      "apps/web",
      "packages/shared",
    ]);
    expect(discovery.workspaces[0]).toEqual({
      id: ".",
      name: "monorepo-pnpm",
      path: ".",
      kind: "root",
      packageManager: "pnpm",
    });
    expect(discovery.workspaces[2]).toEqual({
      id: "apps/web",
      name: "@monorepo/web",
      path: "apps/web",
      kind: "workspace",
      packageManager: "pnpm",
    });
    expect(discovery.ambiguity).toEqual([]);
  });
});

describe("discoverWorkspaces in temporary projects", () => {
  it("supports the workspaces array form and skips matched dirs without a manifest", async () => {
    const root = await project({
      "package.json": json({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/one/package.json": json({ name: "one", private: true }),
      "packages/two/package.json": json({ name: "two", private: true }),
      "packages/empty/README.md": "",
      "node_modules/dep/package.json": json({ name: "dep" }),
    });

    const discovery = await discoverWorkspaces(root);

    expect(discovery.workspaces.map((workspace) => workspace.id)).toEqual([
      ".",
      "packages/one",
      "packages/two",
    ]);
  });

  it("supports the workspaces object form", async () => {
    const root = await project({
      "package.json": json({
        name: "root",
        private: true,
        workspaces: { packages: ["apps/*"] },
      }),
      "apps/web/package.json": json({ name: "web", private: true }),
    });

    const discovery = await discoverWorkspaces(root);

    expect(discovery.workspaces.map((workspace) => workspace.id)).toEqual([".", "apps/web"]);
  });

  it("applies user ignores before matching", async () => {
    const root = await project({
      "package.json": json({ name: "root", private: true, workspaces: ["apps/*"] }),
      "apps/web/package.json": json({ name: "web", private: true }),
      "apps/legacy/package.json": json({ name: "legacy", private: true }),
    });

    const discovery = await discoverWorkspaces(root, { ignore: ["apps/legacy"] });

    expect(discovery.workspaces.map((workspace) => workspace.id)).toEqual([".", "apps/web"]);
  });

  it("records conflicting sources instead of dropping globs silently", async () => {
    const root = await project({
      "package.json": json({ name: "root", private: true, workspaces: ["packages/*"] }),
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n',
      "apps/web/package.json": json({ name: "web", private: true }),
      "packages/shared/package.json": json({ name: "shared", private: true }),
    });

    const discovery = await discoverWorkspaces(root);

    expect(discovery.workspaces.map((workspace) => workspace.id)).toEqual([
      ".",
      "apps/web",
      "packages/shared",
    ]);
    expect(discovery.ambiguity).toEqual([
      {
        kind: "workspace-sources",
        message:
          "Conflicting workspace globs in pnpm-workspace.yaml and package.json; all globs are applied. Keep one source or align them.",
        candidates: ["pnpm-workspace.yaml", "package.json"],
      },
    ]);
  });
});

describe("parsePnpmWorkspaceYaml", () => {
  it("reads only the packages sequence", () => {
    const content = [
      "# comment",
      "packages:",
      '  - "apps/*"',
      "  - 'packages/*'",
      "  - tools/cli # inline comment",
      "onlyBuiltDependencies:",
      "  - esbuild",
    ].join("\n");

    expect(parsePnpmWorkspaceYaml(content)).toEqual(["apps/*", "packages/*", "tools/cli"]);
  });
});
