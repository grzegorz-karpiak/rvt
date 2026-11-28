import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuleDetail, RuleSummary } from "../../src/core/registry/types.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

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

const SUMMARY_KEYS = [
  "applicability",
  "category",
  "defaultSeverity",
  "documentationPath",
  "id",
  "since",
  "status",
  "title",
].sort();
const DETAIL_KEYS = [
  ...SUMMARY_KEYS,
  "description",
  "detection",
  "limitations",
  "rationale",
].sort();

function expectKeys(value: object, keys: readonly string[]): void {
  expect(Object.keys(value).sort()).toEqual([...keys]);
}

/** Every rule must point at a documentation page that exists in the repository. */
async function expectDocumented(rule: RuleSummary): Promise<void> {
  await expect(access(path.join(repoRoot, rule.documentationPath))).resolves.toBeUndefined();
}

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "rvt-rules-"));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("rvt rules", () => {
  it("lists every rule with id, category, severity and applicability", async () => {
    const result = await run(["rules", "list", "--color", "never"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("RVT ");
    expect(result.stdout).toContain("RVT-PKG-001");
    expect(result.stdout).toContain("category=package-metadata");
    expect(result.stdout).toContain("severity=medium");
    expect(result.stdout).toContain("applies to:");
    expect(result.stdout).toContain("package.json");
    expect(result.stdout.endsWith("\n")).toBe(true);
  });

  it("emits exactly one JSON array of RuleSummary documents", async () => {
    const result = await run(["rules", "list", "--format", "json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");

    // Throws when stdout holds anything but the document, which is the purity check.
    const parsed: unknown = JSON.parse(result.stdout);
    expect(Array.isArray(parsed)).toBe(true);
    const rules = parsed as RuleSummary[];
    expect(rules.map((rule) => rule.id)).toContain("RVT-PKG-001");
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length);
    for (const rule of rules) {
      expectKeys(rule, SUMMARY_KEYS);
      expect(rule.title).not.toBe("");
      expect(rule.category).not.toBe("");
      expect(rule.applicability).toBeTypeOf("object");
      await expectDocumented(rule);
    }
  });

  it("shows one rule's metadata, rationale, detection and limits", async () => {
    const result = await run(["rules", "show", "RVT-PKG-001", "--color", "never"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    for (const token of [
      "RVT-PKG-001",
      "package-metadata",
      "docs/rules/RVT-PKG-001.md",
      "Description",
      "Rationale",
      "Detection",
      "Limitations",
    ]) {
      expect(result.stdout).toContain(token);
    }
  });

  it("emits exactly one JSON RuleDetail document", async () => {
    const result = await run(["rules", "show", "RVT-PKG-001", "--format", "json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");

    const parsed: unknown = JSON.parse(result.stdout);
    const detail = parsed as RuleDetail;
    expectKeys(detail, DETAIL_KEYS);
    expect(detail.id).toBe("RVT-PKG-001");
    for (const text of [
      detail.description,
      detail.rationale,
      detail.detection,
      detail.limitations,
    ]) {
      expect(text).not.toBe("");
    }
    await expectDocumented(detail);
  });

  it("exits 2 with a hint listing known rules for an unknown id", async () => {
    const result = await run(["rules", "show", "RVT-NOPE-999"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain('unknown rule "RVT-NOPE-999"');
    expect(result.stderr).toContain("Known rules:");
    expect(result.stderr).toContain("RVT-PKG-001");
  });

  it("refuses --format sarif instead of printing a different format", async () => {
    for (const args of [
      ["rules", "list", "--format", "sarif"],
      ["rules", "show", "RVT-PKG-001", "--format", "sarif"],
    ]) {
      const result = await run(args);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--format sarif is not available yet");
    }
  });

  it("writes the report atomically with --output and keeps stdout empty", async () => {
    const file = path.join(tmpDir, "rules.json");
    const direct = await run(["rules", "list", "--format", "json"]);
    const written = await run(["rules", "list", "--format", "json", "--output", file]);

    expect(written.exitCode).toBe(0);
    expect(written.stdout).toBe("");
    expect(written.stderr).toContain(file);
    expect(await readFile(file, "utf8")).toBe(direct.stdout);
  });

  it("is deterministic across runs", async () => {
    const args = [
      ["rules", "list"],
      ["rules", "show", "RVT-PKG-001", "--format", "json"],
    ];
    for (const one of args) {
      const first = await run(one);
      const second = await run(one);
      expect(second.stdout).toBe(first.stdout);
    }
  });

  it("requires a subcommand", async () => {
    const result = await run(["rules"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Usage: rvt rules");
  });
});
