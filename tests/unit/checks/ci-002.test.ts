import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { ci002NodeVersionRule } from "../../../src/checks/ci/ci-002-node-version.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const FIXTURE = path.join(import.meta.dirname, "../../../fixtures/github-workflows");

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-ci-002-"));
  tempRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

async function runOn(root: string): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return ci002NodeVersionRule.run({ root: detection.stack.root, stack: detection.stack });
}

function manifest(engines?: string): string {
  return JSON.stringify(
    {
      name: "fixture",
      private: true,
      ...(engines === undefined ? {} : { engines: { node: engines } }),
    },
    null,
    2,
  );
}

interface JobSpec {
  id?: string;
  workingDirectory?: string;
  /** Raw YAML value of strategy.matrix.node-version, for example `[24, 26]`. */
  matrix?: string;
  /** actions/setup-node `node-version` values. */
  setupNode?: string[];
  /** actions/setup-node `node-version-file` values. */
  nodeVersionFile?: string[];
}

function workflow(jobs: JobSpec[]): string {
  const lines = ["name: Node", "on: [push]", "jobs:"];
  for (const job of jobs) {
    lines.push(`  ${job.id ?? "build"}:`, "    runs-on: ubuntu-latest");
    if (job.workingDirectory !== undefined) {
      lines.push(
        "    defaults:",
        "      run:",
        `        working-directory: ${job.workingDirectory}`,
      );
    }
    if (job.matrix !== undefined) {
      lines.push("    strategy:", "      matrix:", `        node-version: ${job.matrix}`);
    }
    lines.push("    steps:");
    for (const version of job.setupNode ?? []) {
      lines.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        `          node-version: "${version}"`,
      );
    }
    for (const file of job.nodeVersionFile ?? []) {
      lines.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        `          node-version-file: ${file}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

describe("RVT-CI-002 on fixtures", () => {
  it("reports the setup-node version outside the root engines range", async () => {
    const outcome = await runOn(FIXTURE);

    expect(
      outcome.findings.map((finding) => [
        finding.location?.file,
        finding.location?.line,
        finding.evidence?.nodeVersion,
        finding.evidence?.engines,
        finding.evidence?.packageJson,
      ]),
    ).toEqual([[".github/workflows/node-version.yml", 9, "22", ">=24", "package.json"]]);
    expect(outcome.note).toContain("dynamic Node version");
  });

  it("keeps every finding valid against the result contract", async () => {
    const outcome = await runOn(FIXTURE);

    for (const finding of outcome.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });

  it("is not applicable when the project has no workflows", async () => {
    const root = path.join(import.meta.dirname, "../../../fixtures/basic-ts");
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toContain("no GitHub Actions workflows");
  });
});

describe("RVT-CI-002 manifest resolution", () => {
  it("passes when every requested version intersects engines.node", async () => {
    const root = await tempProject({
      "package.json": manifest(">=24"),
      ".github/workflows/node.yml": workflow([{ setupNode: ["26"], matrix: "[24, 26]" }]),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("checks the root contract and the job workspace contract", async () => {
    const root = await tempProject({
      "package.json": manifest(">=24"),
      "apps/web/package.json": manifest(">=22"),
      ".github/workflows/node.yml": workflow([
        { id: "inside", workingDirectory: "apps/web", setupNode: ["22"] },
        { id: "legacy", workingDirectory: "apps/web", setupNode: ["20"] },
      ]),
    });

    const outcome = await runOn(root);

    expect(
      outcome.findings.map((finding) => [
        finding.evidence?.nodeVersion,
        finding.evidence?.engines,
        finding.evidence?.packageJson,
      ]),
    ).toEqual([
      ["22", ">=24", "package.json"],
      ["20", ">=24", "package.json"],
      ["20", ">=22", "apps/web/package.json"],
    ]);
  });

  it("reads node-version-file and notes a missing one", async () => {
    const root = await tempProject({
      "package.json": manifest(">=24"),
      ".nvmrc": "26\n",
      ".github/workflows/node.yml": workflow([
        { id: "pinned", nodeVersionFile: [".nvmrc"] },
        { id: "missing", nodeVersionFile: [".missing"] },
      ]),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain(".missing does not exist");
  });

  it("is not applicable without engines.node", async () => {
    const root = await tempProject({
      "package.json": manifest(),
      ".github/workflows/node.yml": workflow([{ setupNode: ["22"] }]),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no engines.node declared");
  });

  it("notes an engines.node that is not a semver range", async () => {
    const root = await tempProject({
      "package.json": manifest(">=banana"),
      ".github/workflows/node.yml": workflow([{ setupNode: ["22"] }]),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("is not a semver range");
  });

  it("notes unsupported Node aliases instead of guessing", async () => {
    const root = await tempProject({
      "package.json": manifest(">=24"),
      ".github/workflows/node.yml": workflow([{ setupNode: ["lts/*"] }]),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("unsupported Node version");
  });

  it("refuses a working directory that escapes the root", async () => {
    const root = await tempProject({
      "package.json": manifest(">=24"),
      ".github/workflows/node.yml": workflow([
        { workingDirectory: "../outside", setupNode: ["22"] },
      ]),
    });

    const outcome = await runOn(root);

    expect(outcome.note).toContain("escapes the project root");
    expect(outcome.findings).toHaveLength(1);
  });
});
