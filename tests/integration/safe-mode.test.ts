import { access, cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCheck } from "../../src/cli/commands/check.js";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const candidateFixture = path.join(repoRoot, "fixtures", "trust", "candidate");
const basePolicy = path.join(repoRoot, "fixtures", "trust", "base", "rvt.config.json");

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * Copies the candidate fixture to a temp directory and checks the base policy
 * into it under `.trusted/`, the way a CI job checks out the trusted ref
 * inside the candidate workspace (the loader rejects a config outside the root).
 */
async function prepareCandidate(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-trust-"));
  tempDirs.push(root);
  await cp(candidateFixture, root, { recursive: true });
  await mkdir(path.join(root, ".trusted"), { recursive: true });
  await cp(basePolicy, path.join(root, ".trusted", "rvt.config.json"));
  return root;
}

interface CheckRun {
  exitCode: number;
  envelope: ResultEnvelope;
  stderr: string;
}

async function check(
  root: string,
  options: { configPath?: string; safeMode?: boolean } = {},
): Promise<CheckRun> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCheck(
    {
      root,
      format: "json",
      color: false,
      profile: "ci",
      rules: [],
      ignore: [],
      noConfig: false,
      noCustom: false,
      safeMode: options.safeMode ?? false,
      ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
      rvtVersion: "0.1.0-test",
    },
    {
      stdout: {
        write: (chunk: string) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk: string) => {
          stderr += chunk;
        },
      },
    },
  );
  return { exitCode, envelope: JSON.parse(stdout) as ResultEnvelope, stderr };
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function checkEntry(envelope: ResultEnvelope, checkId: string) {
  const entry = envelope.checks.find((candidate) => candidate.checkId === checkId);
  if (entry === undefined) {
    throw new Error(`missing check ${checkId}`);
  }
  return entry;
}

describe("--safe-mode trust fixtures", () => {
  it("runs the trusted policy over the candidate root: the rule still runs and fails", async () => {
    const root = await prepareCandidate();
    const { exitCode, envelope, stderr } = await check(root, {
      configPath: ".trusted/rvt.config.json",
      safeMode: true,
    });

    expect(stderr).toBe("");
    // The candidate config disables the rule, but --config never reads it.
    expect(checkEntry(envelope, "builtin:RVT-PKG-001").status).toBe("failed");
    expect(exitCode).toBe(1);
    expect(await exists(path.join(root, "marker-command.txt"))).toBe(false);
    expect(await exists(path.join(root, "marker-script.txt"))).toBe(false);
  });

  it("skips tool adapters under --safe-mode with a reason, never as passed", async () => {
    const root = await prepareCandidate();
    const { envelope } = await check(root, {
      configPath: ".trusted/rvt.config.json",
      safeMode: true,
    });

    for (const tool of ["tool:knip", "tool:trivy", "tool:actionlint", "tool:zizmor"]) {
      const entry = checkEntry(envelope, tool);
      expect(entry.status).toBe("skipped");
      expect(entry.reason).toBe("skipped by --safe-mode");
    }
  });

  it("skips candidate custom checks and package scripts under --safe-mode", async () => {
    const root = await prepareCandidate();
    const { exitCode, envelope } = await check(root, {
      configPath: "rvt.config.json",
      safeMode: true,
    });

    for (const checkId of ["custom:marker-command", "custom:marker-script"]) {
      const entry = checkEntry(envelope, checkId);
      expect(entry.status).toBe("skipped");
      expect(entry.reason).toBe("skipped by --safe-mode");
    }
    // A rule disabled by the config is skipped with its own reason, never passed.
    const rule = checkEntry(envelope, "builtin:RVT-PKG-001");
    expect(rule.status).toBe("skipped");
    expect(rule.reason).toBe("disabled by config");
    expect(exitCode).toBe(0);
    expect(await exists(path.join(root, "marker-command.txt"))).toBe(false);
    expect(await exists(path.join(root, "marker-script.txt"))).toBe(false);
  });

  it("control: without --safe-mode the candidate's own checks do run", async () => {
    const root = await prepareCandidate();
    const { exitCode, envelope } = await check(root, { configPath: "rvt.config.json" });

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
    expect(await readFile(path.join(root, "marker-command.txt"), "utf8")).toBe("executed\n");
    expect(await readFile(path.join(root, "marker-script.txt"), "utf8")).toBe("executed\n");
  });
});
