import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";
import type { ToolDatabaseInfo, ToolReport } from "../../src/core/registry/tools.js";
import {
  findOnPath,
  parseTrivyVersionMetadata,
  parseVersion,
} from "../../src/core/registry/tools.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const fixture = path.join(repoRoot, "fixtures", "tools", "trivy-smoke");

interface Probe {
  version: string;
  database: ToolDatabaseInfo;
}

/** Real version and database metadata, exactly as `trivy --version` reports them. */
async function probe(executable: string): Promise<Probe | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, ["--version"]);
    const output = `${stdout}\n${stderr}`;
    const version = parseVersion(output);
    const database = parseTrivyVersionMetadata(output);
    return version === undefined || database === undefined ? undefined : { version, database };
  } catch {
    return undefined;
  }
}

/**
 * A real Trivy with a local vulnerability DB is the point of this suite: it
 * proves the adapter against actual Trivy output instead of recorded fixtures.
 * Without either the suite is skipped, never faked; it never downloads a DB.
 */
const trivy = await findOnPath(["trivy"], { env: process.env, platform: process.platform });
const reported = trivy === undefined ? undefined : await probe(trivy);

const created: string[] = [];

afterAll(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function requireReported(): Probe {
  if (reported === undefined) {
    throw new Error("real Trivy with a local vulnerability DB is not available");
  }
  return reported;
}

/** One private copy per case: the repo fixture is never mutated by a run. */
async function tempCopy(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-trivy-smoke-"));
  created.push(root);
  await cp(fixture, root, { recursive: true });
  // Stored under a non-manifest name so Dependabot does not scan this
  // intentionally-vulnerable fixture; materialize the real lockfile name in the
  // temp copy so Trivy scans it.
  await rename(
    path.join(root, "package-lock.vulnerable.json"),
    path.join(root, "package-lock.json"),
  );
  // rvt check requires a JS/TS project root (package.json present).
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "trivy-smoke", version: "1.0.0", private: true, dependencies: { lodash: "4.17.15" } }, null, 2)}\n`,
    "utf8",
  );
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

describe.skipIf(reported === undefined)("real Trivy", () => {
  it("reports real findings with database metadata and writes nothing", async () => {
    const expected = requireReported();
    const root = await tempCopy();
    const before = await treeHash(root);

    const result = await run(["check", "--root", root, "--profile", "ci", "--format", "json"]);
    const report = JSON.parse(result.stdout) as ResultEnvelope;

    // 0 or 1 depending on the severity the findings map to; 2 would mean
    // incomplete or broken, which is exactly what a real run must not be.
    expect([0, 1]).toContain(result.exitCode);
    const execution = report.checks.find((entry) => entry.checkId === "tool:trivy");
    expect(execution).toBeDefined();
    expect(execution?.status).toBe("failed");
    expect(execution?.tool?.name).toBe("trivy");
    expect(execution?.tool?.version).toBe(expected.version);
    expect(execution?.tool?.database?.version).toBe(expected.database.version);
    expect(execution?.tool?.database?.updatedAt).toBe(expected.database.updatedAt);

    const findings = execution?.findings ?? [];
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding.ruleId).toBe("tool:trivy");
      expect(finding.source.type).toBe("tool");
      expect(finding.source.nativeRuleId).toMatch(/^trivy:/);
    }
    const vulnerabilities = findings.filter((finding) => finding.category === "vulnerability");
    expect(vulnerabilities.length).toBeGreaterThan(0);
    for (const finding of vulnerabilities) {
      expect(finding.location?.file?.endsWith("package-lock.json")).toBe(true);
    }

    expect(await treeHash(root)).toBe(before);
  }, 60_000); // Loading the vulnerability DB is slower than the default 5 s.

  it("lists the real tool as available with its version, range and doc path", async () => {
    const expected = requireReported();
    const root = await tempCopy();
    const result = await run(["tools", "list", "--root", root, "--no-config", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const reports = JSON.parse(result.stdout) as ToolReport[];
    const report = reports.find((entry) => entry.id === "trivy");
    expect(report?.status).toBe("available");
    expect(report?.version).toBe(expected.version);
    expect(report?.supportedRange).toBe(">=0.77 <1");
    expect(report?.documentationPath).toBe("docs/tools/trivy.md");
    expect(report?.database?.version).toBe(expected.database.version);
  });
});
