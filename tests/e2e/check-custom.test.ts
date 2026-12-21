import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const configTemplate = path.join(repoRoot, "fixtures/configs/custom-checks.json");
const fakeScript = path.join(repoRoot, "fixtures/tools/fake-custom.mjs");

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

/**
 * Temporary project with the shared custom-check config. The config template
 * names `node`; here it is pinned to the running executable so the fixtures do
 * not depend on PATH.
 */
async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-check-custom-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "check-custom-fixture", version: "1.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  await copyFile(fakeScript, path.join(root, "fake-custom.mjs"));
  const config = JSON.parse(await readFile(configTemplate, "utf8")) as {
    customChecks: Array<{ command: { command: string } }>;
  };
  for (const check of config.customChecks) {
    if (check.command.command === "node") {
      check.command.command = process.execPath;
    }
  }
  await writeFile(
    path.join(root, "rvt.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );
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

async function checkJson(root: string, args: string[] = []) {
  const result = await run(["check", "--root", root, "--format", "json", ...args]);
  const report = JSON.parse(result.stdout) as ResultEnvelope;
  return { ...result, report };
}

describe("rvt check with custom checks", () => {
  it("runs the selected custom check and skips the others with a reason", async () => {
    const root = await project();
    const result = await checkJson(root, ["--rule", "custom:pass"]);

    expect(result.exitCode).toBe(0);
    expect(check(result.report, "custom:pass")).toMatchObject({
      kind: "custom",
      status: "passed",
      findings: [],
    });
    expect(check(result.report, "custom:fail")).toMatchObject({
      status: "skipped",
      reason: "not selected by --rule",
    });
  });

  it("blocks the run when an exit-code check fails at a blocking severity", async () => {
    const root = await project();
    const result = await checkJson(root, ["--rule", "custom:fail"]);

    expect(result.exitCode).toBe(1);
    expect(result.report.run.status).toBe("blocked");
    const execution = check(result.report, "custom:fail");
    expect(execution.status).toBe("failed");
    expect(execution.findings).toHaveLength(1);
    expect(execution.findings[0]).toMatchObject({
      ruleId: "custom:fail",
      source: { type: "custom", id: "custom:fail" },
      severity: "high",
      evidence: { exitCode: 3 },
    });
  });

  it("keeps a non-blocking rvt-json finding as a warning with the normalized ids", async () => {
    const root = await project();
    const result = await checkJson(root, ["--rule", "custom:json"]);

    expect(result.exitCode).toBe(0);
    expect(result.report.run.status).toBe("passed_with_warnings");
    const execution = check(result.report, "custom:json");
    expect(execution.status).toBe("failed");
    expect(execution.findings[0]).toMatchObject({
      ruleId: "custom:json:no-debug",
      source: { type: "custom", id: "custom:json" },
      severity: "medium",
      location: { file: "src/index.ts", line: 2 },
    });
  });

  it("reports a timed-out check as an error without hanging or claiming a pass", async () => {
    const root = await project();
    const result = await checkJson(root, ["--rule", "custom:timeout"]);

    // An error check is a warning under the current policy (like an optional
    // tool), but the overall status is never a plain pass.
    expect(result.exitCode).toBe(0);
    expect(result.report.run.status).toBe("passed_with_warnings");
    const execution = check(result.report, "custom:timeout");
    expect(execution.status).toBe("error");
    expect(execution.reason).toContain("RVT_PROCESS_TIMEOUT");
  });

  it("keeps a planted secret out of the JSON report", async () => {
    const root = await project();
    const result = await checkJson(root, ["--rule", "custom:env-echo"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).not.toContain("fixture-secret-value");
    expect(result.stderr).not.toContain("fixture-secret-value");
    const execution = check(result.report, "custom:env-echo");
    expect(execution.status).toBe("failed");
    expect(execution.findings[0]?.message).toContain("[REDACTED]");
  });

  it("skips every custom check with --no-custom, even one named by --rule", async () => {
    const root = await project();
    const result = await checkJson(root, ["--no-custom", "--rule", "custom:pass"]);

    expect(result.exitCode).toBe(0);
    const custom = result.report.checks.filter((entry) => entry.kind === "custom");
    expect(custom.length).toBeGreaterThan(0);
    for (const execution of custom) {
      expect(execution.status).toBe("skipped");
      expect(execution.reason).toBe("disabled by --no-custom");
    }
  });

  it("never runs custom checks in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root, ["--profile", "quick"]);

    expect(result.exitCode).toBe(0);
    const custom = result.report.checks.filter((entry) => entry.kind === "custom");
    expect(custom.length).toBeGreaterThan(0);
    for (const execution of custom) {
      expect(execution.status).toBe("skipped");
      expect(execution.reason).toContain('"quick"');
    }
  });

  it("rejects an unknown custom rule id as a usage error", async () => {
    const root = await project();
    const result = await run(["check", "--root", root, "--rule", "custom:unknown"]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('unknown rule "custom:unknown"');
    expect(result.stderr).toContain("custom:pass");
  });
});
