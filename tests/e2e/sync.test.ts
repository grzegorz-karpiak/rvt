import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const inventoryFile = path.join(".rvt", "stack.json");

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(args: string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: repoRoot,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      exitCode: typeof failure.code === "number" ? failure.code : -1,
    };
  }
}

const manifest = { name: "sync-fixture", version: "1.0.0", private: true };
const lockfile = "lockfileVersion: '9.0'\n";

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-sync-e2e-"));
  created.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
      "utf8",
    );
  }
  return root;
}

/** Every file and directory with its bytes, so a no-write test cannot be fooled. */
async function snapshot(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        entries.push(`${relative}/`);
        await walk(full);
      } else {
        entries.push(`${relative}:${(await readFile(full)).toString("base64")}`);
      }
    }
  }
  await walk(root);
  return entries.sort();
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function inventory(root: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(root, inventoryFile), "utf8")) as Record<
    string,
    unknown
  >;
}

interface WorkspaceInventory {
  workspaces: Array<{ id: string }>;
  languages: string[];
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("rvt sync", () => {
  it("creates the inventory from detection and prints added entries", async () => {
    const root = await project({
      "package.json": { ...manifest, packageManager: "pnpm@9.15.0" },
      "pnpm-lock.yaml": lockfile,
      "tsconfig.json": "{}\n",
      "src/index.ts": "export {};\n",
      Dockerfile: "FROM node:22\n",
      ".github/workflows/ci.yml": "name: CI\n",
    });

    const result = await run(["sync", "--root", root]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("+ package manager pnpm@9.15.0");
    expect(result.stdout).toContain("+ language javascript");
    expect(result.stdout).toContain("+ language typescript");
    expect(result.stdout).toContain("+ workspace .");
    expect(result.stdout).toContain("+ infrastructure dockerfile Dockerfile");
    expect(result.stdout).toContain("+ infrastructure GitHub workflow .github/workflows/ci.yml");
    expect(result.stderr).toContain("Wrote .rvt/stack.json");

    const raw = await readFile(path.join(root, inventoryFile), "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    // A committed artifact must not leak the machine-specific absolute root.
    expect(raw).not.toContain(root);
    expect(raw).not.toContain("evidence");

    const written = await inventory(root);
    expect(Object.keys(written)).toEqual(["version", "stack"]);
    expect(written.version).toBe(1);
    const stack = written.stack as Record<string, unknown>;
    expect(stack.languages).toEqual(["javascript", "typescript"]);
    expect(stack.packageManagers).toEqual([{ name: "pnpm", version: "9.15.0" }]);
    expect((stack.workspaces as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: ".",
      kind: "root",
      packageManager: "pnpm",
    });
    expect(stack.infrastructure).toEqual({
      dockerfiles: ["Dockerfile"],
      composeFiles: [],
      githubWorkflows: [".github/workflows/ci.yml"],
    });
    expect(await readdir(path.join(root, ".rvt"))).toEqual(["stack.json"]);
  });

  it("keeps the file byte-identical and reports no changes on a second run", async () => {
    const root = await project({ "package.json": manifest, "pnpm-lock.yaml": lockfile });

    expect((await run(["sync", "--root", root])).exitCode).toBe(0);
    const before = await readFile(path.join(root, inventoryFile), "utf8");

    // Global option before the command name must resolve to the same root.
    const second = await run(["--root", root, "sync"]);

    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain(".rvt/stack.json: no changes");
    expect(await readFile(path.join(root, inventoryFile), "utf8")).toBe(before);
  });

  it("reports added, removed and changed entries", async () => {
    const root = await project({
      "package.json": { ...manifest, packageManager: "pnpm@9.15.0" },
      "pnpm-lock.yaml": lockfile,
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/a/package.json": { name: "a", version: "1.0.0" },
    });
    expect((await run(["sync", "--root", root])).exitCode).toBe(0);

    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ ...manifest, packageManager: "pnpm@10.0.0" }, null, 2)}\n`,
      "utf8",
    );
    let result = await run(["sync", "--root", root]);
    expect(result.stdout).toContain("~ package manager pnpm: version 9.15.0 -> 10.0.0");

    await mkdir(path.join(root, "packages/b"), { recursive: true });
    await writeFile(
      path.join(root, "packages/b/package.json"),
      `${JSON.stringify({ name: "b", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
    result = await run(["sync", "--root", root]);
    expect(result.stdout).toContain("+ workspace packages/b");

    await writeFile(
      path.join(root, "packages/a/package.json"),
      `${JSON.stringify({ name: "a-renamed", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
    result = await run(["sync", "--root", root]);
    expect(result.stdout).toContain("~ workspace packages/a: name a -> a-renamed");

    await rm(path.join(root, "packages/b"), { recursive: true, force: true });
    result = await run(["sync", "--root", root]);
    expect(result.stdout).toContain("- workspace packages/b");
  });

  it("writes nothing with --dry-run", async () => {
    const root = await project({ "package.json": manifest, "src/index.ts": "export {};\n" });
    const before = await snapshot(root);

    const result = await run(["sync", "--root", root, "--dry-run"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("+ workspace .");
    expect(result.stderr).toContain("Dry run: .rvt/stack.json not written.");
    expect(await snapshot(root)).toEqual(before);
    expect(await exists(path.join(root, ".rvt"))).toBe(false);

    // With an existing inventory, a dry run must leave its bytes alone too.
    expect((await run(["sync", "--root", root])).exitCode).toBe(0);
    const written = await readFile(path.join(root, inventoryFile), "utf8");
    await writeFile(path.join(root, "Dockerfile"), "FROM node:22\n", "utf8");

    const second = await run(["sync", "--root", root, "--dry-run"]);

    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain("+ infrastructure dockerfile Dockerfile");
    expect(await readFile(path.join(root, inventoryFile), "utf8")).toBe(written);
  });

  it("warns about a corrupt inventory and regenerates it", async () => {
    const root = await project({ "package.json": manifest });
    const target = path.join(root, inventoryFile);
    await mkdir(path.dirname(target), { recursive: true });

    await writeFile(target, "{ not json\n", "utf8");
    let result = await run(["sync", "--root", root]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("not a valid inventory");
    expect(result.stderr).toContain("regenerating from detection");
    expect((await inventory(root)).version).toBe(1);

    await writeFile(
      target,
      `${JSON.stringify({ version: 1, stack: { languages: "typescript" } })}\n`,
      "utf8",
    );
    result = await run(["sync", "--root", root]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("not a valid inventory");
    expect(((await inventory(root)).stack as WorkspaceInventory).languages).toEqual(["javascript"]);
  });

  it("never edits rvt.config.json and honors ignore.paths", async () => {
    const config = `${JSON.stringify(
      {
        version: 1,
        ignore: { paths: ["packages/ignored"] },
        check: { rules: { "RVT-PKG-001": { enabled: false } } },
      },
      null,
      2,
    )}\n`;
    const root = await project({
      "package.json": manifest,
      "pnpm-lock.yaml": lockfile,
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/kept/package.json": { name: "kept" },
      "packages/ignored/package.json": { name: "ignored" },
      "rvt.config.json": config,
    });

    const result = await run(["sync", "--root", root]);

    expect(result.exitCode).toBe(0);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
    const ids = ((await inventory(root)).stack as WorkspaceInventory).workspaces.map(
      (workspace) => workspace.id,
    );
    expect(ids).toContain("packages/kept");
    expect(ids).not.toContain("packages/ignored");
  });

  it("refuses an invalid config unless --no-config is passed", async () => {
    const root = await project({
      "package.json": manifest,
      "rvt.config.json":
        '{ "version": 1, "check": { "rules": { "RVT-XXX-999": { "enabled": false } } } }\n',
    });

    const refused = await run(["sync", "--root", root]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("invalid configuration");
    expect(refused.stderr).toContain("RVT-XXX-999");
    expect(await exists(path.join(root, ".rvt"))).toBe(false);

    const bypassed = await run(["sync", "--root", root, "--no-config"]);
    expect(bypassed.exitCode).toBe(0);
    expect(await exists(path.join(root, inventoryFile))).toBe(true);
  });

  it("rejects an ignore pattern that escapes the project root", async () => {
    const root = await project({ "package.json": manifest });

    const result = await run(["sync", "--root", root, "--ignore", "../outside"]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Invalid --ignore pattern");
    expect(await exists(path.join(root, ".rvt"))).toBe(false);
  });

  it("fails outside a JavaScript project", async () => {
    const root = await project({ "README.md": "# not a project\n" });

    const result = await run(["sync", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("not a JavaScript or TypeScript project");
    expect(await exists(path.join(root, ".rvt"))).toBe(false);
  });
});
