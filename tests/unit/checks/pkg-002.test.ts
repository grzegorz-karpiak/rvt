import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { pkg002LockfilesRule } from "../../../src/checks/package/pkg-002-lockfiles.js";
import { BUILTIN_RULES, getRule } from "../../../src/core/registry/registry.js";
import { RULE_ID_PATTERN, type RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";
import type { StackModel } from "../../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const monorepo = path.join(repoRoot, "fixtures", "monorepo-pnpm");
const ambiguous = path.join(repoRoot, "fixtures", "ambiguous-lockfiles");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-pkg002-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

function manifest(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: "temp-project", private: true, ...extra });
}

/** A project whose root declares `apps/*` as workspaces. */
function monorepoProject(files: Record<string, string> = {}): Promise<string> {
  return tempProject({
    "package.json": manifest({ workspaces: ["apps/*"] }),
    "apps/web/package.json": JSON.stringify({ name: "web", private: true }),
    ...files,
  });
}

async function runOn(root: string): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return pkg002LockfilesRule.run({ root: detection.stack.root, stack: detection.stack });
}

function expectValidFindings(outcome: RuleOutcome): void {
  for (const finding of outcome.findings) {
    expect(Value.Check(FindingSchema, finding)).toBe(true);
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-PKG-002 on fixtures", () => {
  it("reports exactly one high finding in fixtures/ambiguous-lockfiles", async () => {
    const outcome = await runOn(ambiguous);

    expect(outcome.findings).toEqual([
      {
        ruleId: "RVT-PKG-002",
        source: { type: "builtin", id: "rvt-core" },
        severity: "high",
        category: "package-metadata",
        title: "Conflicting package-manager lockfiles",
        message:
          "Lockfiles from multiple package managers (npm, pnpm): package-lock.json, pnpm-lock.yaml.",
        location: { file: "." },
        evidence: {
          directory: ".",
          lockfiles: "package-lock.json, pnpm-lock.yaml",
          packageManagers: "npm, pnpm",
        },
        recommendation: "Keep one package manager and remove the stale lockfile(s).",
      },
    ]);
    expect(outcome.note).toBeUndefined();
    expectValidFindings(outcome);
  });

  it("reports nothing for a project without lockfiles", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("reports nothing for a monorepo that only declares its manager", async () => {
    const outcome = await runOn(monorepo);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("is deterministic", async () => {
    const first = await runOn(ambiguous);
    const second = await runOn(ambiguous);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe("lockfile conflicts", () => {
  it("accepts a single lockfile", async () => {
    const root = await tempProject({ "package.json": manifest(), "pnpm-lock.yaml": "" });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("accepts two lockfiles of the same manager", async () => {
    for (const files of [
      { "package-lock.json": "", "npm-shrinkwrap.json": "" },
      { "bun.lock": "", "bun.lockb": "" },
    ]) {
      const root = await tempProject({ "package.json": manifest(), ...files });
      const outcome = await runOn(root);
      expect(outcome.findings).toEqual([]);
      expect(outcome.note).toBeUndefined();
    }
  });

  it("lists every manager in canonical order when all four conflict", async () => {
    const root = await tempProject({
      "package.json": manifest(),
      "bun.lock": "",
      "pnpm-lock.yaml": "",
      "yarn.lock": "",
      "package-lock.json": "",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.packageManagers).toBe("npm, pnpm, yarn, bun");
    expect(outcome.findings[0]?.evidence.lockfiles).toBe(
      "bun.lock, package-lock.json, pnpm-lock.yaml, yarn.lock",
    );
  });

  it("reports a conflict inside a workspace with the workspace path", async () => {
    const root = await monorepoProject({
      "pnpm-lock.yaml": "",
      "apps/web/package-lock.json": "",
      "apps/web/yarn.lock": "",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.location).toEqual({ file: "apps/web" });
    expect(outcome.findings[0]?.message).toBe(
      "Lockfiles from multiple package managers (npm, yarn): package-lock.json, yarn.lock.",
    );
  });

  it("notes different managers in different directories instead of failing", async () => {
    const root = await monorepoProject({
      "pnpm-lock.yaml": "",
      "apps/web/package-lock.json": "",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe(
      "lockfiles from different package managers in different directories: .: pnpm (pnpm-lock.yaml); apps/web: npm (package-lock.json)",
    );
  });

  it("notes an unreadable workspace directory instead of crashing", async () => {
    const root = await tempProject({ "apps/web": "not a directory" });
    const stack: StackModel = {
      root,
      packageManagers: [],
      workspaces: [{ id: "apps/web", path: "apps/web", kind: "workspace" }],
      applications: [],
      infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
      ambiguity: [],
    };

    const outcome = await pkg002LockfilesRule.run({ root, stack });

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe("cannot read apps/web (ENOTDIR)");
  });
});

describe("rule registry", () => {
  it("exposes RVT-PKG-002 with stable metadata", () => {
    const rule = getRule("RVT-PKG-002");

    expect(rule).toBe(pkg002LockfilesRule);
    expect(BUILTIN_RULES).toContain(pkg002LockfilesRule);
    expect(rule?.id).toMatch(RULE_ID_PATTERN);
    expect(rule?.title).toBe("Conflicting package-manager lockfiles");
    expect(rule?.category).toBe("package-metadata");
    expect(rule?.defaultSeverity).toBe("high");
    expect(rule?.status).toBe("active");
    expect(rule?.since).toBe("0.2.0");
    expect(rule?.applicability.workspaces).toBe(true);
    expect(rule?.applicability.files).toContain("pnpm-lock.yaml");
  });

  it("points at an existing document that names it", async () => {
    const document = await readFile(
      path.join(repoRoot, pkg002LockfilesRule.documentationPath),
      "utf8",
    );

    expect(document).toContain("RVT-PKG-002");
  });
});
