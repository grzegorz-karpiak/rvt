import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";
import type { ToolReport } from "../../src/core/registry/tools.js";
import { findOnPath, parseVersion } from "../../src/core/registry/tools.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const fixture = path.join(repoRoot, "fixtures", "tools", "knip-smoke");

/**
 * A real Knip on PATH is the point of this suite: it proves the adapter against
 * actual Knip output instead of recorded fixtures. Without one the suite is
 * skipped, never faked.
 */
const knip = await findOnPath(["knip"], { env: process.env, platform: process.platform });

const created: string[] = [];

afterAll(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function requireKnip(): string {
  if (knip === undefined) {
    throw new Error("real Knip is not available");
  }
  return knip;
}

/** One private copy per case: the repo fixture is never mutated by a run. */
async function tempCopy(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-knip-smoke-"));
  created.push(root);
  await cp(fixture, root, { recursive: true });
  return root;
}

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

/** Content hash of the whole tree, so a single written byte changes the digest. */
async function treeHash(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const full = path.join(directory, entry.name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        hash.update(`d:${relative}\n`);
        await walk(full);
      } else {
        hash.update(`f:${relative}\n`);
        hash.update(await readFile(full));
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}

/** Version exactly as the real binary reports it. */
async function realVersion(): Promise<string> {
  const { stdout } = await execFileAsync(requireKnip(), ["--version"]);
  const version = parseVersion(stdout);
  if (version === undefined) {
    throw new Error(`cannot parse a version from Knip output ${JSON.stringify(stdout)}`);
  }
  return version;
}

describe.skipIf(knip === undefined)("real Knip", () => {
  it("normalizes real Knip findings, records the version and writes nothing", async () => {
    const root = await tempCopy();
    const before = await treeHash(root);

    const result = await run(["check", "--root", root, "--profile", "ci", "--format", "json"]);
    const report = JSON.parse(result.stdout) as ResultEnvelope;

    // 0 or 1 depending on the severity Knip's findings map to; 2 would mean
    // incomplete or broken, which is exactly what a real run must not be.
    expect([0, 1]).toContain(result.exitCode);
    const execution = report.checks.find((entry) => entry.checkId === "tool:knip");
    expect(execution).toBeDefined();
    expect(execution?.status).toBe("failed");
    expect(execution?.tool).toEqual({ name: "knip", version: await realVersion() });
    expect(execution?.findings.length).toBeGreaterThan(0);
    for (const finding of execution?.findings ?? []) {
      expect(finding.ruleId).toBe("tool:knip");
      expect(finding.source.type).toBe("tool");
      expect(finding.source.nativeRuleId).toMatch(/^knip:/);
      if (finding.location?.line !== undefined) {
        expect(finding.location.line).toBeGreaterThanOrEqual(1);
      }
      if (finding.location?.column !== undefined) {
        expect(finding.location.column).toBeGreaterThanOrEqual(1);
      }
    }

    expect(await treeHash(root)).toBe(before);
  });

  it("lists the real tool as available with its version, range and doc path", async () => {
    const root = await tempCopy();
    const result = await run(["tools", "list", "--root", root, "--no-config", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const reports = JSON.parse(result.stdout) as ToolReport[];
    const report = reports.find((entry) => entry.id === "knip");
    expect(report?.status).toBe("available");
    expect(report?.version).toBe(await realVersion());
    expect(report?.supportedRange).toBe(">=5 <7");
    expect(report?.documentationPath).toBe("docs/tools/knip.md");
  });
});
