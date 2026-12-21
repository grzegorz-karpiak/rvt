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
const configTemplate = path.join(repoRoot, "fixtures/configs/custom-tools.json");
const fakeScanner = path.join(repoRoot, "fixtures/tools/fake-sarif-scanner.mjs");
const PLANTED_SECRET = "fixture-secret-value";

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

/**
 * Temporary project with the shared custom-tool config. The config template
 * names `node`; here it is pinned to the running executable so the fixtures do
 * not depend on PATH.
 */
async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-check-custom-tools-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "check-custom-tools-fixture", version: "1.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  await copyFile(fakeScanner, path.join(root, "fake-sarif-scanner.mjs"));
  const config = JSON.parse(await readFile(configTemplate, "utf8")) as {
    customTools: Array<{ command: { command: string } }>;
  };
  for (const tool of config.customTools) {
    if (tool.command.command === "node") {
      tool.command.command = process.execPath;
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

describe("rvt check with custom tools", () => {
  it("normalizes SARIF and RVT JSON findings and keeps the source metadata", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.exitCode).toBe(1);
    expect(result.report.run.status).toBe("blocked");

    const scanner = check(result.report, "tool:scanner");
    expect(scanner).toMatchObject({ kind: "tool", status: "failed" });
    expect(scanner.findings[0]).toMatchObject({
      ruleId: "FS-001",
      source: { type: "tool", id: "fake-sarif-scanner", nativeRuleId: "FS-001" },
      severity: "high",
      location: { file: "src/app.ts", line: 4, column: 2 },
    });
    expect(scanner.findings[1]).not.toHaveProperty("location");

    const jsonScanner = check(result.report, "tool:json-scanner");
    expect(jsonScanner.findings[0]).toMatchObject({
      ruleId: "tool:json-scanner:J-1",
      source: { type: "tool", id: "json-scanner" },
      severity: "medium",
    });
  });

  it("reports invalid scanner output as an error, never an empty pass", async () => {
    const root = await project();
    const result = await checkJson(root);

    const broken = check(result.report, "tool:broken");
    expect(broken.status).toBe("error");
    expect(broken.reason).toContain("RVT_PARSE_ERROR");
  });

  it("never leaks a planted secret from scanner output", async () => {
    const root = await project();
    const result = await checkJson(root);

    expect(result.stdout).not.toContain(PLANTED_SECRET);
    expect(result.stderr).not.toContain(PLANTED_SECRET);
    const secret = check(result.report, "tool:secret");
    expect(secret.findings[0]?.message).toContain("[REDACTED]");
  });

  it("exports a valid SARIF document with located findings and preserved sources", async () => {
    const root = await project();
    const result = await run(["check", "--root", root, "--format", "sarif"]);

    expect(result.exitCode).toBe(1);
    const log = JSON.parse(result.stdout) as {
      version: string;
      runs: Array<{
        tool: { driver: { name: string } };
        results: Array<{
          ruleId: string;
          level: string;
          partialFingerprints: Record<string, string>;
          properties: Record<string, unknown>;
        }>;
      }>;
    };
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0]?.tool.driver.name).toBe("rvt");
    // Only findings with a location are exported; the unlocated FS-002 and the
    // broken scanner produce nothing.
    for (const entry of log.runs[0]?.results ?? []) {
      expect(entry.partialFingerprints["rvt/v1"]).toMatch(/^[0-9a-f]{32}$/);
    }
    const external = log.runs[0]?.results.find((entry) => entry.ruleId === "FS-001");
    expect(external).toMatchObject({
      level: "error",
      properties: { sourceType: "tool", sourceId: "fake-sarif-scanner", nativeRuleId: "FS-001" },
    });
  });

  it("never runs custom tools in the quick profile", async () => {
    const root = await project();
    const result = await checkJson(root, ["--profile", "quick"]);

    for (const execution of result.report.checks.filter(
      (entry) =>
        entry.checkId.startsWith("tool:") &&
        entry.checkId !== "tool:knip" &&
        entry.checkId !== "tool:trivy",
    )) {
      expect(execution.status).toBe("skipped");
      expect(execution.reason).toContain('"quick"');
    }
  });

  it("skips every custom tool with --no-custom", async () => {
    const root = await project();
    const result = await checkJson(root, ["--no-custom"]);

    for (const execution of result.report.checks.filter(
      (entry) =>
        entry.checkId.startsWith("tool:") &&
        entry.checkId !== "tool:knip" &&
        entry.checkId !== "tool:trivy" &&
        entry.checkId !== "tool:actionlint" &&
        entry.checkId !== "tool:zizmor",
    )) {
      expect(execution.status).toBe("skipped");
      expect(execution.reason).toBe("disabled by --no-custom");
    }
  });
});
