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
const configFixture = path.join(repoRoot, "fixtures/config-project/rvt.config.json");
const inventoryFile = path.join(".rvt", "stack.json");
const config = await readFile(configFixture, "utf8");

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

const manifest = { name: "config-project", version: "1.0.0", private: true };
const lockfile = "lockfileVersion: '9.0'\n";

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-preservation-e2e-"));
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

async function workspaceIds(root: string): Promise<string[]> {
  const parsed = JSON.parse(await readFile(path.join(root, inventoryFile), "utf8")) as {
    stack: { workspaces: Array<{ id: string }> };
  };
  return parsed.stack.workspaces.map((workspace) => workspace.id);
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("config preservation", () => {
  it("keeps a custom config byte-for-byte across sync and honors its ignore.paths", async () => {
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
    const ids = await workspaceIds(root);
    expect(ids).toContain("packages/kept");
    expect(ids).not.toContain("packages/ignored");
  });

  it("writes nothing with --dry-run, config and inventory included", async () => {
    const root = await project({
      "package.json": manifest,
      "rvt.config.json": config,
    });
    const before = await snapshot(root);

    const result = await run(["sync", "--root", root, "--dry-run"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("+ workspace .");
    expect(result.stderr).toContain("Dry run: .rvt/stack.json not written.");
    expect(await snapshot(root)).toEqual(before);
    expect(await exists(path.join(root, ".rvt"))).toBe(false);
  });

  it("refreshes the inventory without touching the config", async () => {
    const root = await project({
      "package.json": manifest,
      "rvt.config.json": config,
    });
    expect((await run(["sync", "--root", root])).exitCode).toBe(0);
    const inventoryBefore = await readFile(path.join(root, inventoryFile), "utf8");

    await writeFile(path.join(root, "Dockerfile"), "FROM node:22\n", "utf8");
    const dryRun = await run(["sync", "--root", root, "--dry-run"]);
    expect(dryRun.stdout).toContain("+ infrastructure dockerfile Dockerfile");
    expect(await readFile(path.join(root, inventoryFile), "utf8")).toBe(inventoryBefore);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);

    const written = await run(["sync", "--root", root]);
    expect(written.exitCode).toBe(0);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
    const inventoryAfter = JSON.parse(await readFile(path.join(root, inventoryFile), "utf8")) as {
      stack: { infrastructure: { dockerfiles: string[] } };
    };
    expect(inventoryAfter.stack.infrastructure.dockerfiles).toEqual(["Dockerfile"]);
  });
});
