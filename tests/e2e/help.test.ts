import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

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

async function packageVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as {
    version: string;
  };
  return manifest.version;
}

describe("rvt CLI bootstrap", () => {
  it("--version prints the package version and exits 0", async () => {
    const result = await run(["--version"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(await packageVersion());
    expect(result.stderr).toBe("");
  });

  it("--help lists the check command and the global flags", async () => {
    const result = await run(["--help"]);
    expect(result.exitCode).toBe(0);
    for (const token of ["check", "--root", "--format", "--output", "--color"]) {
      expect(result.stdout).toContain(token);
    }
  });

  it("prints help on stdout and exits 2 when no command is given", async () => {
    const result = await run([]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("Usage: rvt");
    expect(result.stderr).toBe("");
  });

  it("exits 2 with a hint on an unknown command", async () => {
    const result = await run(["bogus"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("rvt --help");
  });

  it("exits 2 with a hint on an unknown flag", async () => {
    const result = await run(["check", "--nope"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--nope");
  });
});
