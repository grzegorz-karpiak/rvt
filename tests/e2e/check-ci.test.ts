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
const workflowFixture = path.join(repoRoot, "fixtures", "github-workflows");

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

/** Minimal workflow so actionlint is applicable without any CI rule findings. */
const CLEAN_WORKFLOW = `name: ci
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;

/** Writes an `actionlint` shim that runs the recorded stand-in from the repo. */
async function fakeActionlint(root: string): Promise<void> {
  const binDir = path.join(root, "bin");
  await mkdir(binDir, { recursive: true });
  const script = path.join(repoRoot, "fixtures/tools/actionlint/fake-actionlint.mjs");

  if (isWindows) {
    await writeFile(
      path.join(binDir, "actionlint.cmd"),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(binDir, "actionlint");
    await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, "utf8");
    await chmod(shim, 0o755);
  }
}

/** Config that points tools.actionlint.path at the fake shim and silences the other tools. */
function actionlintConfig(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: 1,
    tools: {
      knip: { enabled: false },
      trivy: { enabled: false },
      actionlint: { path: "bin/actionlint", ...overrides },
    },
  };
}

/** Temporary project with a package.json, one clean workflow and optional config/tool. */
async function project(options: { config?: unknown } = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-check-ci-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "check-ci-fixture", version: "1.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await writeFile(path.join(root, ".github/workflows/ci.yml"), CLEAN_WORKFLOW, "utf8");
  if (options.config !== undefined) {
    await writeFile(
      path.join(root, "rvt.config.json"),
      `${JSON.stringify(options.config, null, 2)}\n`,
      "utf8",
    );
  }
  return root;
}

/** Empty PATH directory: no actionlint executable can be found, on any platform. */
async function emptyPath(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rvt-empty-path-"));
  created.push(directory);
  return directory;
}

type ActionlintMode = "report" | "empty" | "malformed" | "crash";

describe("rvt check with the CI rules", () => {
  it("reports RVT-CI-001 findings for the workflow fixture", async () => {
    const result = await run([
      "check",
      "--root",
      workflowFixture,
      "--rule",
      "RVT-CI-001",
      "--format",
      "json",
    ]);
    const report = JSON.parse(result.stdout) as ResultEnvelope;
    const rule = check(report, "builtin:RVT-CI-001");

    expect(rule.status).toBe("failed");
    expect(rule.findings.length).toBeGreaterThan(0);
    expect(rule.findings.every((finding) => finding.ruleId === "RVT-CI-001")).toBe(true);
  });

  it("reports RVT-CI-002 findings for the workflow fixture", async () => {
    const result = await run([
      "check",
      "--root",
      workflowFixture,
      "--rule",
      "RVT-CI-002",
      "--format",
      "json",
    ]);
    const report = JSON.parse(result.stdout) as ResultEnvelope;
    const rule = check(report, "builtin:RVT-CI-002");

    expect(rule.status).toBe("failed");
    expect(rule.findings.length).toBeGreaterThan(0);
    expect(rule.findings.every((finding) => finding.ruleId === "RVT-CI-002")).toBe(true);
  });
});

describe("rvt check with actionlint", () => {
  async function actionlintProject(mode: ActionlintMode, overrides: Record<string, unknown> = {}) {
    const root = await project({ config: actionlintConfig(overrides) });
    await fakeActionlint(root);
    const result = await checkJson(root, ["--profile", "ci"], { ACTIONLINT_FAKE_MODE: mode });
    return { root, result };
  }

  it("reports actionlint as skipped in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:actionlint")).toMatchObject({ status: "skipped" });
    expect(check(result.report, "tool:actionlint").reason).toContain('"quick"');
  });

  it("reports actionlint findings as a failed tool check with metadata", async () => {
    const { result } = await actionlintProject("report");

    expect(result.exitCode).toBe(1);
    const actionlint = check(result.report, "tool:actionlint");
    expect(actionlint.status).toBe("failed");
    expect(actionlint.findings.length).toBe(3);
    expect(actionlint.findings.map((finding) => finding.source.nativeRuleId)).toEqual([
      "actionlint:syntax-check",
      "actionlint:expression",
      "actionlint:shellcheck",
    ]);
    expect(actionlint.tool).toEqual({ name: "actionlint", version: "1.7.7" });
    expect(result.report.run.status).toBe("blocked");
  });

  it("passes the tool check when actionlint reports no problems", async () => {
    const { result } = await actionlintProject("empty");

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:actionlint").status).toBe("passed");
  });

  it("reports malformed actionlint output as an error, never an empty pass", async () => {
    const { result } = await actionlintProject("malformed");

    expect(result.exitCode).toBe(0);
    const actionlint = check(result.report, "tool:actionlint");
    expect(actionlint.status).toBe("error");
    expect(actionlint.reason).toContain("RVT_PARSE_ERROR");
    expect(result.report.run.status).toBe("passed_with_warnings");
  });

  it("reports a crashing actionlint as an error", async () => {
    const { result } = await actionlintProject("crash");

    const actionlint = check(result.report, "tool:actionlint");
    expect(actionlint.status).toBe("error");
    expect(actionlint.reason).toContain("RVT_PARSE_ERROR");
  });

  it("reports a disabled actionlint as skipped with a reason", async () => {
    const root = await project({ config: actionlintConfig({ enabled: false }) });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:actionlint")).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("exits 2 when a required actionlint is missing", async () => {
    const required = JSON.parse(
      await readFile(path.join(repoRoot, "fixtures/configs/actionlint-missing.json"), "utf8"),
    ) as unknown;
    const root = await project({ config: required });
    const result = await checkJson(root, ["--profile", "ci"], { PATH: await emptyPath() });

    expect(result.exitCode).toBe(2);
    expect(check(result.report, "tool:actionlint").status).toBe("unavailable");
    expect(result.report.run.status).toBe("incomplete");
  });
});

type ZizmorMode = "report" | "empty" | "malformed" | "noinputs" | "crash" | "hang";

/** Writes a `zizmor` shim that runs the recorded stand-in from the repo. */
async function fakeZizmor(root: string): Promise<void> {
  const binDir = path.join(root, "bin");
  await mkdir(binDir, { recursive: true });
  const script = path.join(repoRoot, "fixtures/tools/zizmor/fake-zizmor.mjs");

  if (isWindows) {
    await writeFile(
      path.join(binDir, "zizmor.cmd"),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(binDir, "zizmor");
    await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, "utf8");
    await chmod(shim, 0o755);
  }
}

/** Config that points tools.zizmor.path at the fake shim and silences the other tools. */
function zizmorConfig(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: 1,
    tools: {
      knip: { enabled: false },
      trivy: { enabled: false },
      actionlint: { enabled: false },
      zizmor: { path: "bin/zizmor", ...overrides },
    },
  };
}

describe("rvt check with zizmor", () => {
  async function zizmorProject(
    mode: ZizmorMode,
    overrides: Record<string, unknown> = {},
    env: NodeJS.ProcessEnv = {},
  ) {
    const root = await project({ config: zizmorConfig(overrides) });
    await fakeZizmor(root);
    const result = await checkJson(root, ["--profile", "ci"], {
      ZIZMOR_FAKE_MODE: mode,
      ...env,
    });
    return { root, result };
  }

  it("reports zizmor as skipped in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:zizmor")).toMatchObject({ status: "skipped" });
    expect(check(result.report, "tool:zizmor").reason).toContain('"quick"');
  });

  it("reports zizmor findings as a failed tool check with metadata", async () => {
    const { result } = await zizmorProject("report");

    expect(result.exitCode).toBe(1);
    const zizmor = check(result.report, "tool:zizmor");
    expect(zizmor.status).toBe("failed");
    expect(zizmor.findings).toHaveLength(14);
    expect(zizmor.findings.map((finding) => finding.source.nativeRuleId)).toContain(
      "zizmor:artipacked",
    );
    expect(zizmor.findings.every((finding) => finding.ruleId === "tool:zizmor")).toBe(true);
    expect(zizmor.tool).toEqual({ name: "zizmor", version: "1.33.1" });
    expect(result.report.run.status).toBe("blocked");
  });

  it("passes the tool check when zizmor reports no findings", async () => {
    const { result } = await zizmorProject("empty");

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:zizmor").status).toBe("passed");
  });

  it("selects only the named tool with --rule tool:zizmor", async () => {
    const root = await project({ config: zizmorConfig() });
    await fakeZizmor(root);
    const result = await checkJson(root, ["--profile", "ci", "--rule", "tool:zizmor"], {
      ZIZMOR_FAKE_MODE: "report",
    });

    expect(result.exitCode).toBe(1);
    expect(check(result.report, "tool:zizmor").status).toBe("failed");
    expect(check(result.report, "builtin:RVT-CI-001")).toMatchObject({
      status: "skipped",
      reason: "not selected by --rule",
    });
    expect(check(result.report, "tool:actionlint")).toMatchObject({
      status: "skipped",
      reason: "not selected by --rule",
    });
  });

  it("rejects an unknown tool id with exit 2 and the known ids", async () => {
    const result = await run([
      "check",
      "--root",
      workflowFixture,
      "--rule",
      "tool:nope",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('unknown rule "tool:nope"');
    expect(result.stderr).toContain("tool:zizmor");
  });

  it("runs offline by default and never needs a token", async () => {
    const { result } = await zizmorProject(
      "empty",
      {},
      {
        ZIZMOR_FAKE_REQUIRE_OFFLINE: "1",
        GH_TOKEN: "ghp_offline_sentinel_never_used",
        HTTPS_PROXY: "http://127.0.0.1:9",
        HTTP_PROXY: "http://127.0.0.1:9",
      },
    );

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:zizmor").status).toBe("passed");
    expect(result.stdout).not.toContain("ghp_offline_sentinel_never_used");
  });

  it("drops --offline only with the online opt-in", async () => {
    const { result } = await zizmorProject(
      "empty",
      { online: true },
      { ZIZMOR_FAKE_REQUIRE_ONLINE: "1" },
    );

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:zizmor").status).toBe("passed");
  });

  it("reports malformed zizmor output as an error, never an empty pass", async () => {
    const { result } = await zizmorProject("malformed");

    expect(result.exitCode).toBe(0);
    const zizmor = check(result.report, "tool:zizmor");
    expect(zizmor.status).toBe("error");
    expect(zizmor.reason).toContain("RVT_PARSE_ERROR");
  });

  it("reports a no-inputs exit code as an error", async () => {
    const { result } = await zizmorProject("noinputs");

    const zizmor = check(result.report, "tool:zizmor");
    expect(zizmor.status).toBe("error");
    expect(zizmor.reason).toContain("no workflow inputs");
  });

  it("reports a crashing zizmor as an error", async () => {
    const { result } = await zizmorProject("crash");

    const zizmor = check(result.report, "tool:zizmor");
    expect(zizmor.status).toBe("error");
    expect(zizmor.reason).toContain("RVT_PARSE_ERROR");
  });

  it("reports a timed-out zizmor as an error instead of hanging", async () => {
    const { result } = await zizmorProject("hang", { timeoutMs: 200 });

    const zizmor = check(result.report, "tool:zizmor");
    expect(zizmor.status).toBe("error");
    expect(zizmor.reason).toContain("RVT_PROCESS_TIMEOUT");
  });

  it("reports a disabled zizmor as skipped with a reason", async () => {
    const root = await project({ config: zizmorConfig({ enabled: false }) });
    const result = await checkJson(root, ["--profile", "ci"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "tool:zizmor")).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("exits 2 when a required zizmor is missing", async () => {
    const required = JSON.parse(
      await readFile(path.join(repoRoot, "fixtures/configs/zizmor-missing.json"), "utf8"),
    ) as unknown;
    const root = await project({ config: required });
    const result = await checkJson(root, ["--profile", "ci"], { PATH: await emptyPath() });

    expect(result.exitCode).toBe(2);
    expect(check(result.report, "tool:zizmor").status).toBe("unavailable");
    expect(result.report.run.status).toBe("incomplete");
  });
});
