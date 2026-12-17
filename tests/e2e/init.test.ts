import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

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

const validManifest = { name: "init-fixture", version: "1.0.0", private: true };
const expectedConfig = '{\n  "version": 1\n}\n';

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-init-e2e-"));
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

/** Reads `rvt.config.json`, or undefined when init did not create it. */
async function readConfig(root: string): Promise<string | undefined> {
  try {
    return await readFile(path.join(root, "rvt.config.json"), "utf8");
  } catch {
    return undefined;
  }
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("rvt init", () => {
  it("creates a minimal valid config and prints the package.json snippet", async () => {
    const root = await project({
      "package.json": validManifest,
      "tsconfig.json": "{}\n",
    });
    const manifestBefore = await readFile(path.join(root, "package.json"), "utf8");

    const result = await run(["init", "--root", root]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(await readConfig(root)).toBe(expectedConfig);
    expect(await readFile(path.join(root, "package.json"), "utf8")).toBe(manifestBefore);
    expect(result.stderr).toContain("Created rvt.config.json");
    expect(result.stderr).toContain("typescript");
    expect(result.stderr).toContain('"rvt:check": "rvt check"');
    expect(result.stderr).toContain("not written");
  });

  it("refuses to overwrite an existing config", async () => {
    const root = await project({ "package.json": validManifest });
    const existing = '{ "version": 1, "check": { "profile": "ci" } }\n';
    await writeFile(path.join(root, "rvt.config.json"), existing, "utf8");

    const result = await run(["init", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(await readConfig(root)).toBe(existing);
    expect(result.stderr).toContain("already exists");
    expect(result.stderr).toContain("hint:");
  });

  it("prints the config with --dry-run and writes nothing", async () => {
    const root = await project({ "package.json": validManifest });

    const result = await run(["init", "--root", root, "--dry-run"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(expectedConfig);
    expect(await readConfig(root)).toBeUndefined();
    expect(result.stderr).toContain("not written");
  });

  it("refuses --dry-run when the config already exists", async () => {
    const root = await project({ "package.json": validManifest });
    await writeFile(path.join(root, "rvt.config.json"), expectedConfig, "utf8");

    const result = await run(["init", "--root", root, "--dry-run"]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(await readConfig(root)).toBe(expectedConfig);
    expect(result.stderr).toContain("already exists");
  });

  it("fails on a directory that is not a JavaScript or TypeScript project", async () => {
    const root = await project({ "README.md": "# not a project\n" });

    const result = await run(["init", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("No package.json found");
    expect(result.stderr).toContain("Run rvt check from a project root");
    expect(await readConfig(root)).toBeUndefined();
  });

  it("fails on a root that does not exist", async () => {
    const root = path.join(os.tmpdir(), "rvt-init-missing-root");

    const result = await run(["init", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("rvt init:");
    expect(await readConfig(root)).toBeUndefined();
  });

  it("writes a config that rvt check loads as the project config", async () => {
    const root = await project({ "package.json": validManifest });
    expect((await run(["init", "--root", root])).exitCode).toBe(0);

    const result = await run(["check", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const envelope = JSON.parse(result.stdout) as {
      run: { config: { path: string | null; source: string; hash: string | null } };
    };
    expect(envelope.run.config).toEqual({
      path: path.join(root, "rvt.config.json"),
      source: "project",
      hash: null,
    });
  });
});
