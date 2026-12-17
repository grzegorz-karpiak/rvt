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
const fixtureConfig = path.join(repoRoot, "fixtures", "config-project", "rvt.config.json");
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

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-config-preservation-"));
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

/** A healthy pnpm monorepo plus the full v1 config; no finding should make check exit 1. */
async function configProject(): Promise<string> {
  return project({
    "package.json": {
      name: "config-project",
      version: "1.0.0",
      private: true,
      packageManager: "pnpm@9.15.0",
    },
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/app/package.json": { name: "app", version: "1.0.0" },
    "packages/legacy/package.json": { name: "legacy", version: "1.0.0" },
    "dist/generated.js": "export {};\n",
    "src/index.ts": "export {};\n",
    "rvt.config.json": await readFile(fixtureConfig, "utf8"),
  });
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("rvt.config.json preservation", () => {
  it("writes nothing with --dry-run and never edits the config when syncing", async () => {
    const root = await configProject();
    const config = await readFile(path.join(root, "rvt.config.json"), "utf8");
    const before = await snapshot(root);

    const dryRun = await run(["sync", "--root", root, "--dry-run"]);

    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stderr).toContain("Dry run: .rvt/stack.json not written.");
    expect(await snapshot(root)).toEqual(before);
    expect(await exists(path.join(root, ".rvt"))).toBe(false);

    const synced = await run(["sync", "--root", root]);

    expect(synced.exitCode).toBe(0);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
    expect(JSON.parse(config)).toEqual(JSON.parse(await readFile(fixtureConfig, "utf8")));
    expect(await readdir(path.join(root, ".rvt"))).toEqual(["stack.json"]);
    // The only filesystem change is the inventory: everything else keeps its bytes.
    const after = (await snapshot(root)).filter((entry) => !entry.startsWith(".rvt/"));
    expect(after).toEqual(before);

    const inventory = JSON.parse(await readFile(path.join(root, inventoryFile), "utf8")) as {
      stack: { workspaces: Array<{ id: string }> };
    };
    const workspaceIds = inventory.stack.workspaces.map((workspace) => workspace.id);
    expect(workspaceIds).toContain("packages/app");
    expect(workspaceIds).not.toContain("packages/legacy");

    const inventoryBytes = await readFile(path.join(root, inventoryFile), "utf8");
    const second = await run(["sync", "--root", root]);

    expect(second.exitCode).toBe(0);
    expect(second.stdout).toContain(".rvt/stack.json: no changes");
    expect(await readFile(path.join(root, inventoryFile), "utf8")).toBe(inventoryBytes);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
  });

  it("leaves the config untouched by check and by init", async () => {
    const root = await configProject();
    const config = await readFile(path.join(root, "rvt.config.json"), "utf8");

    const checked = await run(["check", "--root", root, "--format", "json"]);

    expect(checked.exitCode).toBe(0);
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
    expect(await exists(path.join(root, ".rvt"))).toBe(false);

    const initialized = await run(["init", "--root", root]);

    expect(initialized.exitCode).toBe(2);
    expect(initialized.stderr).toContain("rvt.config.json already exists");
    expect(await readFile(path.join(root, "rvt.config.json"), "utf8")).toBe(config);
  });
});
