import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listRules } from "../../src/core/registry/registry.js";
import { validateResultEnvelope } from "../../src/core/result/envelope.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const pkgInvalid = path.join(repoRoot, "fixtures", "pkg-invalid");
const notAProject = path.join(repoRoot, "fixtures", "not-a-project");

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

/** Drops the volatile fields so two runs can be compared byte for byte. */
function withoutVolatileFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutVolatileFields);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "startedAt" && key !== "durationMs")
        .map(([key, item]) => [key, withoutVolatileFields(item)]),
    );
  }
  return value;
}

function parseJson(stdout: string): Record<string, unknown> {
  // Throws when stdout holds anything but the document, which is the purity check.
  return JSON.parse(stdout) as Record<string, unknown>;
}

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "rvt-check-"));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("rvt check", () => {
  it("exits 0 with a passing terminal report", async () => {
    const result = await run(["check", "--root", basicTs]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Result: PASSED");
    // fixtures/basic-ts declares no workspace and has no .env.example, Compose
    // file or Dockerfile, so RVT-WS-001, RVT-ENV-001, RVT-ENV-002,
    // RVT-DOCKER-001, RVT-DOCKER-002, RVT-DOCKER-003 and RVT-DOCKER-004 are
    // not applicable.
    expect(result.stdout).toContain(`${listRules().length - 7} passed`);
    expect(result.stdout).toContain("7 not applicable");
    expect(result.stdout).not.toContain("\u001b[");
  });

  it("exits 0 with warnings when findings are below the blocking threshold", async () => {
    const result = await run(["check", "--root", pkgInvalid]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("PASSED WITH WARNINGS");
    expect(result.stdout).toContain("2 medium");
  });

  it("exits 1 when --fail-on makes a finding blocking", async () => {
    const result = await run(["check", "--root", pkgInvalid, "--fail-on", "medium"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Result: BLOCKED (2 blocking findings)");
  });

  it("exits 2 with guidance when the project is unsupported", async () => {
    const result = await run(["check", "--root", notAProject]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("not a JavaScript or TypeScript project");
    expect(result.stderr).toContain("Run rvt check from a project root");
  });

  it("exits 2 with guidance when the root does not exist", async () => {
    const result = await run(["check", "--root", path.join(repoRoot, "fixtures", "missing")]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("does not exist");
  });

  it("emits one SARIF 2.1.0 document with --format sarif", async () => {
    const result = await run(["check", "--root", basicTs, "--format", "sarif"]);
    expect(result.exitCode).toBe(0);
    const log = JSON.parse(result.stdout) as {
      version: string;
      runs: Array<{ tool: { driver: { name: string } } }>;
    };
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0]?.tool.driver.name).toBe("rvt");
  });

  it("writes exactly one valid JSON document and exits 1 for blocking findings", async () => {
    const result = await run([
      "check",
      "--root",
      pkgInvalid,
      "--format",
      "json",
      "--fail-on",
      "medium",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("");

    const envelope = parseJson(result.stdout);
    // The envelope does not record the effective threshold in stage 1, so the
    // validator needs the same `--fail-on` value to recompute the summary.
    expect(validateResultEnvelope(envelope, { failOn: "medium" })).toEqual([]);
    expect(envelope.findings).toHaveLength(2);
    expect(envelope.run).toMatchObject({ status: "blocked", exitCode: 1 });
  });

  it("reports a clean run as valid JSON with the excluded tool as a warning", async () => {
    const result = await run(["check", "--root", basicTs, "--format", "json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");

    const envelope = parseJson(result.stdout);
    expect(validateResultEnvelope(envelope)).toEqual([]);
    expect(envelope.run).toMatchObject({ status: "passed_with_warnings", exitCode: 0 });
    const checks = envelope.checks as Array<{ checkId: string; status: string }>;
    expect(
      checks.filter(
        (check) =>
          check.status === "failed" || check.status === "unavailable" || check.status === "error",
      ),
    ).toEqual([]);
    expect(checks.find((check) => check.checkId === "tool:knip")).toMatchObject({
      status: "skipped",
    });
    expect(envelope.stack).toBeDefined();
  });

  it("resolves global options the same way before and after the command", async () => {
    const before = await run(["--root", basicTs, "--format", "json", "check"]);
    const after = await run(["check", "--root", basicTs, "--format", "json"]);
    expect(before.exitCode).toBe(0);
    expect(after.exitCode).toBe(0);
    expect(withoutVolatileFields(parseJson(before.stdout))).toEqual(
      withoutVolatileFields(parseJson(after.stdout)),
    );
  });

  it("writes --output atomically, keeps stdout empty and names the file on stderr", async () => {
    const target = path.join(tmpDir, "report.json");
    const result = await run([
      "check",
      "--root",
      pkgInvalid,
      "--format",
      "json",
      "--output",
      target,
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(target);

    const written = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
    expect(validateResultEnvelope(written)).toEqual([]);

    const leftovers = (await readdir(tmpDir)).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("colors the terminal report only when asked to", async () => {
    const always = await run(["check", "--root", pkgInvalid, "--color", "always"]);
    const never = await run(["check", "--root", pkgInvalid, "--color", "never"]);
    expect(always.stdout).toContain("\u001b[");
    expect(never.stdout).not.toContain("\u001b[");
  });

  it("never colors machine output", async () => {
    const result = await run([
      "check",
      "--root",
      pkgInvalid,
      "--format",
      "json",
      "--color",
      "always",
    ]);
    expect(result.stdout).not.toContain("\u001b[");
  });
});
