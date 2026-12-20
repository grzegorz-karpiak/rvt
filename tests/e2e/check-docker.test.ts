import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { validateResultEnvelope } from "../../src/core/result/envelope.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

interface Check {
  checkId: string;
  status: string;
  reason?: string;
  findings: Array<{
    ruleId: string;
    message: string;
    location?: { file: string; line?: number };
    evidence?: Record<string, string>;
  }>;
}

interface RunResult {
  exitCode: number;
  checks: Check[];
}

/** Runs `rvt check --format json` on a fixture and validates the result contract. */
async function checkFixture(fixture: string): Promise<RunResult> {
  const root = path.join(repoRoot, "fixtures", fixture);
  let stdout: string;
  let exitCode: number;
  try {
    const result = await execFileAsync(
      process.execPath,
      [bin, "check", "--root", root, "--format", "json"],
      { cwd: repoRoot },
    );
    stdout = result.stdout;
    exitCode = 0;
  } catch (error) {
    const failure = error as { stdout?: string; code?: number | string };
    stdout = failure.stdout ?? "";
    exitCode = typeof failure.code === "number" ? failure.code : -1;
  }
  const envelope = JSON.parse(stdout) as unknown;
  expect(validateResultEnvelope(envelope)).toEqual([]);
  return { exitCode, checks: (envelope as { checks: Check[] }).checks };
}

function dockerCheck(run: RunResult, ruleId: string): Check {
  const check = run.checks.find((entry) => entry.checkId === `builtin:${ruleId}`);
  expect(check, `${ruleId} is registered`).toBeDefined();
  return check as Check;
}

describe("rvt check docker fixtures", () => {
  it("reports a consistent Dockerfile/Compose project as clean", async () => {
    const run = await checkFixture("docker-compose-app");

    expect(run.exitCode).toBe(0);
    for (const ruleId of ["RVT-DOCKER-001", "RVT-DOCKER-002", "RVT-DOCKER-003", "RVT-DOCKER-004"]) {
      const check = dockerCheck(run, ruleId);
      expect(check.status, ruleId).toBe("passed");
      expect(check.findings, ruleId).toHaveLength(0);
    }
  });

  it("reports the port disagreement across app, Dockerfile and Compose", async () => {
    const run = await checkFixture("port-mismatch");

    expect(run.exitCode).toBe(1);
    const check = dockerCheck(run, "RVT-DOCKER-001");
    expect(check.status).toBe("failed");
    expect(check.findings).toHaveLength(1);
    expect(check.findings[0]?.message).toContain("8080");
    expect(check.findings[0]?.message).toContain("3000");
    expect(check.findings[0]?.location?.file).toBe("Dockerfile");
  });

  it("reports the runtime artifact the final stage never copies", async () => {
    const run = await checkFixture("docker-missing-dist");

    expect(run.exitCode).toBe(1);
    const check = dockerCheck(run, "RVT-DOCKER-002");
    expect(check.status).toBe("failed");
    expect(check.findings).toHaveLength(1);
    expect(check.findings[0]?.evidence).toMatchObject({
      dockerfile: "Dockerfile",
      missingPaths: "/app/dist/index.js (Dockerfile:9)",
    });
  });

  it("reports the healthcheck binary the final stage never provides", async () => {
    const run = await checkFixture("docker-healthcheck-missing");

    expect(run.exitCode).toBe(1);
    const check = dockerCheck(run, "RVT-DOCKER-004");
    expect(check.status).toBe("failed");
    expect(check.findings).toHaveLength(1);
    expect(check.findings[0]?.message).toContain("inspected 0 package installs, 1 copies");
    expect(check.findings[0]?.evidence).toMatchObject({
      binary: "curl",
      baseImage: "debian:bookworm-slim",
      installedPackages: "none",
      copiedPaths: "/app (from build)",
    });
  });

  it("reports every broken Compose reference", async () => {
    const run = await checkFixture("compose-broken-refs");

    expect(run.exitCode).toBe(1);
    const check = dockerCheck(run, "RVT-DOCKER-003");
    expect(check.status).toBe("failed");
    expect(check.findings).toHaveLength(4);
    const references = check.findings.map((finding) => finding.evidence?.reference ?? "");
    expect([...references].sort()).toEqual([
      "build.context: ./missing-context",
      "build.dockerfile: Dockerfile.prod",
      "depends_on: ghost",
      "env_file: .env.missing",
    ]);
  });
});
