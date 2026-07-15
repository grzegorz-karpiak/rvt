import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { detectStack, type StackDetection } from "../../src/core/stack/detect.js";
import { type StackModel, StackModelSchema } from "../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const notAProject = path.join(repoRoot, "fixtures", "not-a-project");

const tempDirs: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-stack-"));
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

function failureOf(detection: StackDetection): Extract<StackDetection, { ok: false }> {
  if (detection.ok) {
    throw new Error("expected an unsupported result");
  }
  return detection;
}

const manifest = JSON.stringify({ name: "temp-project", version: "1.0.0", private: true });

describe("detectStack on fixtures/basic-ts", () => {
  it("builds a contract-valid stack for a zero-config npm TypeScript project", async () => {
    const stack = stackOf(await detectStack(basicTs));

    expect(Value.Check(StackModelSchema, stack)).toBe(true);
    expect(stack.root).toBe(path.resolve(basicTs));
    expect(stack.workspaces).toEqual([
      { id: ".", name: "basic-ts", path: ".", kind: "root", packageManager: "npm" },
    ]);
    expect(stack.packageManagers).toEqual([
      {
        name: "npm",
        version: "11.0.0",
        evidence: [
          { kind: "manifest-dependency", path: "package.json", detail: "packageManager field" },
        ],
      },
    ]);
    expect(stack.languages).toEqual([
      {
        name: "javascript",
        evidence: [
          { kind: "file-presence", path: "package.json", detail: "Node.js package manifest" },
        ],
      },
      {
        name: "typescript",
        evidence: [
          { kind: "manifest-dependency", path: "package.json", detail: "typescript dependency" },
          {
            kind: "config-file",
            path: "tsconfig.json",
            detail: "TypeScript project configuration",
          },
        ],
      },
    ]);
    expect(stack.applications).toEqual([]);
    expect(stack.infrastructure).toEqual({
      dockerfiles: [],
      composeFiles: [],
      githubWorkflows: [],
    });
    expect(stack.ambiguity).toEqual([]);
  });

  it("is deterministic", async () => {
    const first = await detectStack(basicTs);
    const second = await detectStack(basicTs);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it("normalizes a trailing separator in the root", async () => {
    const stack = stackOf(await detectStack(`${basicTs}${path.sep}`));
    expect(stack.root).toBe(path.resolve(basicTs));
  });

  it("resolves a relative root against the working directory", async () => {
    const stack = stackOf(await detectStack(path.relative(process.cwd(), basicTs)));
    expect(stack.root).toBe(path.resolve(basicTs));
  });
});

describe("detectStack on fixtures/not-a-project", () => {
  it("reports an unsupported project instead of an empty success", async () => {
    const failure = failureOf(await detectStack(notAProject));

    expect(failure.code).toBe("unsupported-project");
    expect(failure.root).toBe(path.resolve(notAProject));
    expect(failure.message).toContain("package.json");
    expect(failure.hint).toContain("--root");
  });
});

describe("package-manager detection", () => {
  it.each([
    ["package-lock.json", "npm"],
    ["npm-shrinkwrap.json", "npm"],
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
  ])("maps %s to %s", async (lockfile, manager) => {
    const root = await project({ "package.json": manifest, [lockfile]: "" });
    const stack = stackOf(await detectStack(root));

    expect(stack.packageManagers.map((entry) => entry.name)).toEqual([manager]);
    expect(stack.workspaces[0]?.packageManager).toBe(manager);
    expect(stack.ambiguity).toEqual([]);
  });

  it("records conflicting lockfiles as ambiguity without picking one", async () => {
    const root = await project({
      "package.json": manifest,
      "package-lock.json": "",
      "pnpm-lock.yaml": "",
    });
    const stack = stackOf(await detectStack(root));

    expect(stack.packageManagers.map((entry) => entry.name)).toEqual(["npm", "pnpm"]);
    expect(stack.workspaces[0]?.packageManager).toBeUndefined();
    expect(stack.ambiguity).toEqual([
      {
        kind: "package-manager",
        message:
          "Conflicting package-manager signals: npm, pnpm. Keep one lockfile or remove the stale one.",
        candidates: ["npm", "pnpm"],
      },
    ]);
  });

  it("records a declared manager that disagrees with a lockfile as ambiguity", async () => {
    const root = await project({
      "package.json": JSON.stringify({
        name: "temp-project",
        version: "1.0.0",
        private: true,
        packageManager: "pnpm@9.0.0",
      }),
      "package-lock.json": "",
    });
    const stack = stackOf(await detectStack(root));

    expect(stack.packageManagers.map((entry) => entry.name)).toEqual(["npm", "pnpm"]);
    expect(stack.packageManagers.find((entry) => entry.name === "pnpm")?.version).toBe("9.0.0");
    expect(stack.workspaces[0]?.packageManager).toBeUndefined();
    expect(stack.ambiguity[0]?.candidates).toEqual(["npm", "pnpm"]);
  });

  it("keeps two lockfiles of the same manager unambiguous", async () => {
    const root = await project({
      "package.json": manifest,
      "package-lock.json": "",
      "npm-shrinkwrap.json": "",
    });
    const stack = stackOf(await detectStack(root));

    expect(stack.packageManagers).toHaveLength(1);
    expect(stack.packageManagers[0]?.evidence).toHaveLength(2);
    expect(stack.ambiguity).toEqual([]);
  });
});

describe("manifest and root handling", () => {
  it("tolerates an unparseable manifest so package rules can report it", async () => {
    const root = await project({ "package.json": "{ this is not json", "tsconfig.json": "{}" });
    const stack = stackOf(await detectStack(root));

    expect(stack.workspaces[0]).toEqual({ id: ".", path: ".", kind: "root" });
    expect(stack.languages?.map((entry) => entry.name)).toEqual(["javascript", "typescript"]);
    expect(JSON.stringify(stack)).not.toContain("this is not json");
  });

  it("reports a missing root directory", async () => {
    const root = await project({});
    const missing = path.join(root, "missing");
    const failure = failureOf(await detectStack(missing));

    expect(failure.code).toBe("invalid-root");
    expect(failure.root).toBe(path.resolve(missing));
  });

  it("reports a root that is a file, not a directory", async () => {
    const root = await project({ "package.json": "{}" });
    const failure = failureOf(await detectStack(path.join(root, "package.json")));

    expect(failure.code).toBe("invalid-root");
  });
});
