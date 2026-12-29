import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { ToolReport } from "../../src/core/registry/tools.js";
import { findOnPath, parseVersion } from "../../src/core/registry/tools.js";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

/**
 * A real actionlint on PATH is the point of this suite: it proves the adapter
 * against actual actionlint output instead of recorded fixtures. Without one
 * the suite is skipped, never faked.
 */
const actionlint = await findOnPath(["actionlint"], {
  env: process.env,
  platform: process.platform,
});

const created: string[] = [];

afterAll(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function requireActionlint(): string {
  if (actionlint === undefined) {
    throw new Error("real actionlint is not available");
  }
  return actionlint;
}

/** Broken workflow: `matrix.missing` is not defined, which actionlint reports. */
const BROKEN_WORKFLOW = `name: smoke
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo \${{ matrix.missing }}
`;

/** Temporary project with a package.json and one workflow actionlint rejects. */
async function tempProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-actionlint-smoke-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "actionlint-smoke", version: "1.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await writeFile(path.join(root, ".github/workflows/broken.yml"), BROKEN_WORKFLOW, "utf8");
  // actionlint exits with code 3 when it cannot discover a project root.
  await execFileAsync("git", ["init", "-q"], { cwd: root });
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
  const { stdout } = await execFileAsync(requireActionlint(), ["--version"]);
  const version = parseVersion(stdout);
  if (version === undefined) {
    throw new Error(`cannot parse a version from actionlint output ${JSON.stringify(stdout)}`);
  }
  return version;
}

describe.skipIf(actionlint === undefined)("real actionlint", () => {
  it("normalizes real actionlint findings, records the version and writes nothing", async () => {
    const root = await tempProject();
    const before = await treeHash(root);

    const result = await run(["check", "--root", root, "--profile", "ci", "--format", "json"]);
    const report = JSON.parse(result.stdout) as ResultEnvelope;

    // 0 or 1 depending on the severity the finding maps to; 2 would mean
    // incomplete or broken, which is exactly what a real run must not be.
    expect([0, 1]).toContain(result.exitCode);
    const execution = report.checks.find((entry) => entry.checkId === "tool:actionlint");
    expect(execution).toBeDefined();
    expect(execution?.status).toBe("failed");
    expect(execution?.tool).toEqual({ name: "actionlint", version: await realVersion() });
    expect(execution?.findings.length).toBeGreaterThan(0);
    for (const finding of execution?.findings ?? []) {
      expect(finding.ruleId).toBe("tool:actionlint");
      expect(finding.source.type).toBe("tool");
      expect(finding.source.nativeRuleId).toMatch(/^actionlint/);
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
    const root = await tempProject();
    const result = await run(["tools", "list", "--root", root, "--no-config", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const reports = JSON.parse(result.stdout) as ToolReport[];
    const report = reports.find((entry) => entry.id === "actionlint");
    expect(report?.status).toBe("available");
    expect(report?.version).toBe(await realVersion());
    expect(report?.supportedRange).toBe(">=1 <2");
    expect(report?.documentationPath).toBe("docs/tools/actionlint.md");
  });
});
