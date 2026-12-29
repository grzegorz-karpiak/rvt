import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const candidateFixture = path.join(repoRoot, "fixtures", "trust", "candidate");
const basePolicy = path.join(repoRoot, "fixtures", "trust", "base", "rvt.config.json");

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

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * The candidate checkout plus the trusted policy inside it under `.trusted/`,
 * the only shape the loader accepts (a config outside the root is refused).
 */
async function prepareCandidate(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-trust-e2e-"));
  tempDirs.push(root);
  await cp(candidateFixture, root, { recursive: true });
  await mkdir(path.join(root, ".trusted"), { recursive: true });
  await cp(basePolicy, path.join(root, ".trusted", "rvt.config.json"));
  return root;
}

function parseEnvelope(stdout: string): ResultEnvelope {
  return JSON.parse(stdout) as ResultEnvelope;
}

function checkEntry(envelope: ResultEnvelope, checkId: string) {
  const entry = envelope.checks.find((candidate) => candidate.checkId === checkId);
  if (entry === undefined) {
    throw new Error(`missing check ${checkId}`);
  }
  return entry;
}

describe("trusted policy over a candidate checkout", () => {
  it("keeps a required rule running even though the candidate config disables it", async () => {
    const root = await prepareCandidate();
    const { stdout, stderr, exitCode } = await run([
      "check",
      "--root",
      root,
      "--config",
      ".trusted/rvt.config.json",
      "--profile",
      "ci",
      "--format",
      "json",
    ]);

    expect(stderr).toBe("");
    expect(exitCode).toBe(1);
    expect(checkEntry(parseEnvelope(stdout), "builtin:RVT-PKG-001").status).toBe("failed");
  });

  it("reports the rule skipped, never passed, when the candidate policy is used", async () => {
    const root = await prepareCandidate();
    const { stdout, exitCode } = await run([
      "check",
      "--root",
      root,
      "--config",
      "rvt.config.json",
      "--profile",
      "ci",
      "--format",
      "json",
    ]);

    const envelope = parseEnvelope(stdout);
    const failing = envelope.checks
      .filter((entry) => entry.status === "failed" || entry.status === "error")
      .map((entry) => ({
        id: entry.checkId,
        status: entry.status,
        reason: entry.reason,
        findings: entry.findings,
      }));
    expect(failing).toEqual([]);
    expect(exitCode).toBe(0);
    const rule = checkEntry(envelope, "builtin:RVT-PKG-001");
    expect(rule.status).toBe("skipped");
    expect(rule.reason).toBe("disabled by config");
  });

  it("refuses a policy config outside the project root", async () => {
    const root = await prepareCandidate();
    const { stderr, exitCode } = await run([
      "check",
      "--root",
      root,
      "--config",
      "../base/rvt.config.json",
      "--profile",
      "ci",
    ]);

    expect(exitCode).toBe(2);
    expect(stderr).toContain("outside the project root");
  });

  it("keeps exit code 2 for a usage error", async () => {
    const root = await prepareCandidate();
    const { stderr, exitCode } = await run([
      "check",
      "--root",
      root,
      "--rule",
      "RVT-NOPE-999",
      "--format",
      "json",
    ]);

    expect(exitCode).toBe(2);
    expect(stderr).toContain("unknown rule");
  });
});
