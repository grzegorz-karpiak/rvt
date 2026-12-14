import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

/** D-004: `quick` p95 on a 1,000-file fixture, on CI-class hardware. */
const P95_BUDGET_MS = 5_000;
/** Nearest-rank p95 needs 20 samples to differ from the plain maximum. */
const SAMPLES = 20;
const FIXTURE_FILES = 1_000;
const IGNORED_FILES = 1_000;
const WORKSPACES = ["alpha", "beta", "gamma", "delta"] as const;

let fixtureRoot: string;

beforeAll(async () => {
  fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "rvt-perf-"));
  await createFixture(fixtureRoot);
}, 180_000);

afterAll(async () => {
  await rm(fixtureRoot, { recursive: true, force: true });
});

describe("quick profile performance fixture", () => {
  it("holds exactly 1,000 files outside the ignored tree", async () => {
    expect(await countFiles(fixtureRoot)).toBe(FIXTURE_FILES);
    expect(await countFiles(fixtureRoot, { includeIgnored: true })).toBe(
      FIXTURE_FILES + IGNORED_FILES,
    );
  });
});

describe("quick profile performance", () => {
  it(`stays within the ${P95_BUDGET_MS} ms p95 budget on ${FIXTURE_FILES} files (D-004)`, async () => {
    // The warmup proves the CLI path and the report shape before anything is timed.
    const warmup = await runQuickCheck();
    expect(warmup.report.run.profile).toBe("quick");
    expect(warmup.report.run.exitCode).toBe(0);

    const samples: number[] = [];
    for (let index = 0; index < SAMPLES; index += 1) {
      const measured = await runQuickCheck();
      expect(measured.report.run.exitCode).toBe(0);
      samples.push(measured.wallMs);
    }

    const sorted = [...samples].sort((left, right) => left - right);
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1] ?? Number.POSITIVE_INFINITY;
    const median = sorted[Math.floor(sorted.length / 2)] ?? Number.POSITIVE_INFINITY;
    const environment = `${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? "unknown CPU"}, Node ${process.version}`;
    process.stdout.write(
      `quick profile on ${FIXTURE_FILES} files: median ${Math.round(median)} ms, p95 ${Math.round(p95)} ms (${SAMPLES} samples; ${environment})\n`,
    );

    expect(
      p95,
      `p95 over budget. Samples (ms): ${samples.map((ms) => Math.round(ms)).join(", ")}; ${environment}`,
    ).toBeLessThanOrEqual(P95_BUDGET_MS);
  }, 180_000);
});

interface QuickCheckRun {
  wallMs: number;
  report: { run: { profile: string; exitCode: number } };
}

async function runQuickCheck(): Promise<QuickCheckRun> {
  const start = performance.now();
  const { stdout } = await execFileAsync(process.execPath, [
    bin,
    "check",
    "--root",
    fixtureRoot,
    "--profile",
    "quick",
    "--format",
    "json",
  ]);
  const wallMs = performance.now() - start;
  return { wallMs, report: JSON.parse(stdout) as QuickCheckRun["report"] };
}

/**
 * Builds a deterministic project with exactly FIXTURE_FILES non-ignored files.
 * A workspace is declared so the pruned walker runs, and `node_modules` holds
 * IGNORED_FILES files that must never be entered.
 */
async function createFixture(root: string): Promise<void> {
  await writeFixtureFile(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "rvt-perf-fixture",
        version: "0.0.0",
        private: true,
        type: "module",
        workspaces: ["packages/*"],
      },
      null,
      2,
    )}\n`,
  );
  await writeFixtureFile(
    root,
    "tsconfig.json",
    `${JSON.stringify(
      { compilerOptions: { strict: true, module: "NodeNext", moduleResolution: "NodeNext" } },
      null,
      2,
    )}\n`,
  );

  for (const workspace of WORKSPACES) {
    await writeFixtureFile(
      root,
      `packages/${workspace}/package.json`,
      `${JSON.stringify({ name: `@rvt-perf/${workspace}`, version: "0.0.0", private: true }, null, 2)}\n`,
    );
  }

  // Fill up to exactly FIXTURE_FILES non-ignored files, 40 per directory.
  let written = 2 + WORKSPACES.length;
  for (let index = 0; written < FIXTURE_FILES; index += 1) {
    const workspace = WORKSPACES[index % WORKSPACES.length] ?? "alpha";
    const directory = `packages/${workspace}/src/module-${Math.floor(index / 40)}`;
    await writeFixtureFile(root, `${directory}/file-${index}.ts`, sourceFile(index));
    written += 1;
  }

  for (let index = 0; index < IGNORED_FILES; index += 1) {
    const dependency = `dep-${String(Math.floor(index / 50)).padStart(2, "0")}`;
    await writeFixtureFile(
      root,
      `node_modules/${dependency}/file-${index}.js`,
      "module.exports = {};\n",
    );
  }
}

async function writeFixtureFile(root: string, relative: string, content: string): Promise<void> {
  const absolute = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

function sourceFile(index: number): string {
  return [
    "// Generated for the D-004 performance fixture; the size matters, the content does not.",
    `export interface Value${index} {`,
    "  readonly index: number;",
    "  readonly label: string;",
    "}",
    "",
    `export const value${index}: Value${index} = { index: ${index}, label: "value-${index}" };`,
    "",
  ].join("\n");
}

/** Counts files recursively; `node_modules` is pruned unless explicitly included. */
async function countFiles(
  directory: string,
  options: { includeIgnored?: boolean } = {},
): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" && options.includeIgnored !== true) {
        continue;
      }
      count += await countFiles(path.join(directory, entry.name), options);
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}
