import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";
import type { CheckExecution } from "../../src/core/result/types.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const isWindows = process.platform === "win32";

const created: string[] = [];

afterAll(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(args: string[], env?: NodeJS.ProcessEnv): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: repoRoot,
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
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

type FakeMode = "report" | "empty" | "malformed" | "crash";

/** Writes an executable fake Knip under `<root>/bin`; returns nothing, path is fixed. */
async function fakeKnip(root: string, mode: FakeMode, version = "6.0.0"): Promise<void> {
  const binDir = path.join(root, "bin");
  await mkdir(binDir, { recursive: true });
  const report = await readFile(path.join(repoRoot, "fixtures/tools/knip/report.json"), "utf8");

  const script = `const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(${JSON.stringify(version)});
  process.exit(0);
}
if (mode === "empty") {
  process.stdout.write('{"issues":[],"suppressed":[]}\\n');
  process.exit(0);
}
if (mode === "malformed") {
  process.stdout.write('{"issues": [');
  process.exit(1);
}
if (mode === "crash") {
  process.stderr.write(${JSON.stringify("knip: configuration could not be loaded\n")});
  process.exit(2);
}
process.stdout.write(${JSON.stringify(report)});
process.exit(1);
`;
  await writeFile(path.join(binDir, "knip.mjs"), script, "utf8");

  if (isWindows) {
    await writeFile(
      path.join(binDir, "knip.cmd"),
      `@echo off\r\n"${process.execPath}" "%~dp0knip.mjs" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(binDir, "knip");
    await writeFile(
      shim,
      `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/knip.mjs" "$@"\n`,
      "utf8",
    );
    await chmod(shim, 0o755);
  }
}

type TrivyMode = "report" | "secret" | "empty" | "malformed" | "crash" | "db-missing";

/**
 * Writes a `trivy` shim that runs the recorded Trivy stand-in from the repo;
 * the behavior is selected with TRIVY_FAKE_MODE, exactly like the real tool
 * would be configured from outside.
 */
async function fakeTrivy(root: string): Promise<void> {
  const binDir = path.join(root, "bin");
  await mkdir(binDir, { recursive: true });
  const script = path.join(repoRoot, "fixtures/tools/trivy/fake-trivy.mjs");

  if (isWindows) {
    await writeFile(
      path.join(binDir, "trivy.cmd"),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(binDir, "trivy");
    await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, "utf8");
    await chmod(shim, 0o755);
  }
}

/** Config that points tools.trivy.path at the fake shim and silences Knip. */
function trivyConfig(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: 1,
    tools: { knip: { enabled: false }, trivy: { path: "bin/trivy", ...overrides } },
  };
}

interface ProjectOptions {
  config?: unknown;
  fake?: FakeMode;
  version?: string;
}

/** Config that points tools.knip.path at the fake shim inside the project root. */
function fakeConfig(overrides: Record<string, unknown> = {}): unknown {
  return { version: 1, tools: { knip: { path: "bin/knip", ...overrides } } };
}

/** Temporary project with a package.json (so the stack is JS/TS) and optional config/tool. */
async function project(options: ProjectOptions = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-check-tools-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "check-tools-fixture", version: "1.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  if (options.fake !== undefined) {
    await fakeKnip(root, options.fake, options.version);
  }
  if (options.config !== undefined) {
    await writeFile(
      path.join(root, "rvt.config.json"),
      `${JSON.stringify(options.config, null, 2)}\n`,
      "utf8",
    );
  }
  return root;
}

function check(report: ResultEnvelope, checkId: string): CheckExecution {
  const execution = report.checks.find((entry) => entry.checkId === checkId);
  if (execution === undefined) {
    throw new Error(
      `missing ${checkId} in ${report.checks.map((entry) => entry.checkId).join(", ")}`,
    );
  }
  return execution;
}

async function checkJson(root: string, args: string[] = [], env?: NodeJS.ProcessEnv) {
  const result = await run(["check", "--root", root, "--format", "json", ...args], env);
  const report = JSON.parse(result.stdout) as ResultEnvelope;
  return { ...result, report };
}

/** Empty PATH directory: no knip executable can be found, on any platform. */
async function emptyPath(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rvt-empty-path-"));
  created.push(directory);
  return directory;
}

describe("rvt check with tools", () => {
  it("reports Knip as skipped in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:knip")).toMatchObject({ status: "skipped" });
    expect(check(result.report, "tool:knip").reason).toContain('"quick"');
  });

  it("never reports passed when an optional tool is missing", async () => {
    const root = await project();
    const result = await checkJson(root, ["--profile", "ci"], { PATH: await emptyPath() });

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:knip").status).toBe("unavailable");
    expect(result.report.run.status).toBe("passed_with_warnings");
    expect(result.report.run.status).not.toBe("passed");
  });

  it("exits 2 when a required tool is missing", async () => {
    const required = JSON.parse(
      await readFile(path.join(repoRoot, "fixtures/configs/knip-missing.json"), "utf8"),
    ) as unknown;
    const root = await project({ config: required });
    const result = await checkJson(root, ["--profile", "ci"], { PATH: await emptyPath() });

    expect(result.exitCode).toBe(2);
    expect(check(result.report, "tool:knip").status).toBe("unavailable");
    expect(result.report.run.status).toBe("incomplete");
  });

  it("reports Knip findings as a failed tool check with metadata", async () => {
    const root = await project({ fake: "report", config: fakeConfig() });
    const result = await checkJson(root, ["--profile", "ci", "--fail-on", "medium"]);

    expect(result.exitCode).toBe(1);
    const knip = check(result.report, "tool:knip");
    expect(knip.status).toBe("failed");
    expect(knip.findings.length).toBeGreaterThan(0);
    expect(knip.tool).toEqual({ name: "knip", version: "6.0.0" });
    expect(result.report.run.status).toBe("blocked");
  });

  it("passes the tool check when Knip reports no issues", async () => {
    const root = await project({ fake: "empty", config: fakeConfig() });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:knip").status).toBe("passed");
  });

  it("reports malformed tool output as an error, never an empty pass", async () => {
    const root = await project({ fake: "malformed", config: fakeConfig() });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    const knip = check(result.report, "tool:knip");
    expect(knip.status).toBe("error");
    expect(knip.reason).toContain("RVT_PARSE_ERROR");
    expect(result.report.run.status).toBe("passed_with_warnings");
  });

  it("reports a disabled tool as skipped with a reason", async () => {
    const root = await project({
      config: { version: 1, tools: { knip: { enabled: false } } },
    });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:knip")).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("reports an unsupported Knip version as unavailable", async () => {
    const root = await project({
      fake: "report",
      version: "4.9.0",
      config: fakeConfig(),
    });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    const knip = check(result.report, "tool:knip");
    expect(knip.status).toBe("unavailable");
    expect(knip.reason).toContain("outside the supported range");
    expect(result.report.run.status).not.toBe("passed");
  });
});

describe("rvt check with Trivy", () => {
  async function trivyProject(mode: TrivyMode, overrides: Record<string, unknown> = {}) {
    const root = await project({ config: trivyConfig(overrides) });
    await fakeTrivy(root);
    const result = await checkJson(root, ["--profile", "ci"], { TRIVY_FAKE_MODE: mode });
    return { root, result };
  }

  it("reports Trivy as skipped in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:trivy")).toMatchObject({ status: "skipped" });
    expect(check(result.report, "tool:trivy").reason).toContain('"quick"');
  });

  it("reports Trivy findings as a failed tool check with database metadata", async () => {
    const root = await project({ config: trivyConfig() });
    await fakeTrivy(root);
    const result = await checkJson(root, ["--profile", "ci", "--fail-on", "medium"], {
      TRIVY_FAKE_MODE: "report",
    });

    expect(result.exitCode).toBe(1);
    const trivy = check(result.report, "tool:trivy");
    expect(trivy.status).toBe("failed");
    expect(trivy.findings.length).toBeGreaterThan(0);
    expect(trivy.tool).toEqual({
      name: "trivy",
      version: "0.77.0",
      database: { version: "2", updatedAt: "2026-12-19 13:11:26.326022121 +0000 UTC" },
    });
    expect(result.report.run.status).toBe("blocked");
  });

  it("passes the tool check when Trivy reports no findings", async () => {
    const { result } = await trivyProject("empty");

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:trivy").status).toBe("passed");
  });

  it("reports malformed Trivy output as an error, never an empty pass", async () => {
    const { result } = await trivyProject("malformed");

    expect(result.exitCode).toBe(0);
    const trivy = check(result.report, "tool:trivy");
    expect(trivy.status).toBe("error");
    expect(trivy.reason).toContain("RVT_PARSE_ERROR");
    expect(result.report.run.status).toBe("passed_with_warnings");
  });

  it("maps a missing Trivy database to unavailable with an update hint", async () => {
    const { result } = await trivyProject("db-missing");

    expect(result.exitCode).toBe(0);
    const trivy = check(result.report, "tool:trivy");
    expect(trivy.status).toBe("unavailable");
    expect(trivy.reason).toContain("trivy fs --download-db-only");
    // No DB block in the version output: metadata is omitted, never invented.
    expect(trivy.tool).toEqual({ name: "trivy", version: "0.77.0" });
    expect(result.report.run.status).not.toBe("passed");
  });

  it("reports a different Trivy failure as an error", async () => {
    const { result } = await trivyProject("crash");

    const trivy = check(result.report, "tool:trivy");
    expect(trivy.status).toBe("error");
    expect(trivy.reason).toContain("RVT_PARSE_ERROR");
  });

  it("reports a disabled Trivy as skipped with a reason", async () => {
    const root = await project({ config: trivyConfig({ enabled: false }) });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:trivy")).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("exits 2 when a required Trivy is missing", async () => {
    const required = JSON.parse(
      await readFile(path.join(repoRoot, "fixtures/configs/trivy-missing.json"), "utf8"),
    ) as unknown;
    const root = await project({ config: required });
    const result = await checkJson(root, ["--profile", "ci"], { PATH: await emptyPath() });

    expect(result.exitCode).toBe(2);
    expect(check(result.report, "tool:trivy").status).toBe("unavailable");
    expect(result.report.run.status).toBe("incomplete");
  });

  it("never serializes a Trivy secret in JSON or terminal output", async () => {
    const root = await project({ config: trivyConfig() });
    await fakeTrivy(root);
    const env = { TRIVY_FAKE_MODE: "secret" };

    const json = await checkJson(root, ["--profile", "ci"], env);
    const trivy = check(json.report, "tool:trivy");
    expect(trivy.findings.some((finding) => finding.category === "secret")).toBe(true);

    const terminal = await run(["check", "--root", root, "--profile", "ci"], env);
    for (const sentinel of ["********************", "githubToken"]) {
      expect(json.stdout).not.toContain(sentinel);
      expect(json.stderr).not.toContain(sentinel);
      expect(terminal.stdout).not.toContain(sentinel);
      expect(terminal.stderr).not.toContain(sentinel);
    }
  });

  it("runs Trivy without any network access", async () => {
    const root = await project({ config: trivyConfig() });
    await fakeTrivy(root);
    const deadProxy = "http://127.0.0.1:9";

    const result = await checkJson(root, ["--profile", "ci"], {
      TRIVY_FAKE_MODE: "empty",
      HTTP_PROXY: deadProxy,
      HTTPS_PROXY: deadProxy,
      ALL_PROXY: deadProxy,
      NO_PROXY: "",
    });

    // The fake refuses to run unless every network-disabling flag was passed,
    // and the dead proxy would fail any connection attempt.
    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:trivy").status).toBe("passed");
  });
});
