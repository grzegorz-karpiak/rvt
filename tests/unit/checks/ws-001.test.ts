import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { ws001WorkspacesRule } from "../../../src/checks/workspace/ws-001-workspaces.js";
import { BUILTIN_RULES, getRule } from "../../../src/core/registry/registry.js";
import { RULE_ID_PATTERN, type RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const monorepo = path.join(repoRoot, "fixtures", "monorepo-pnpm");
const broken = path.join(repoRoot, "fixtures", "monorepo-broken-ws");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-ws001-"));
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

async function runOn(root: string): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return ws001WorkspacesRule.run({ root: detection.stack.root, stack: detection.stack });
}

function expectValidFindings(outcome: RuleOutcome): void {
  for (const finding of outcome.findings) {
    expect(Value.Check(FindingSchema, finding)).toBe(true);
    for (const value of Object.values(finding.evidence)) {
      expect(typeof value).toBe("string");
      expect(String(value).length).toBeLessThanOrEqual(120);
    }
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-WS-001 on fixtures", () => {
  it("reports one finding per broken declaration in fixtures/monorepo-broken-ws", async () => {
    const outcome = await runOn(broken);

    expect(outcome.findings.map((finding) => finding.evidence.problem)).toEqual([
      "empty-glob",
      "duplicate-name",
      "dangling-workspace-dependency",
    ]);
    expect(outcome.findings[0]?.evidence).toEqual({
      glob: "packages/*",
      matched: "0",
      problem: "empty-glob",
      packages: "",
    });
    expect(outcome.findings[0]?.location).toEqual({ file: "package.json" });
    expect(outcome.findings[1]?.evidence.packages).toBe(
      "@broken/web (apps/api), @broken/web (apps/web)",
    );
    expect(outcome.findings[1]?.location).toEqual({ file: "apps/web/package.json" });
    expect(outcome.findings[2]?.evidence.packages).toBe("@broken/shared");
    expect(outcome.findings[2]?.location).toEqual({ file: "apps/web/package.json" });
    expect(outcome.note).toBeUndefined();
    expectValidFindings(outcome);
  });

  it("reports nothing for a healthy monorepo", async () => {
    const outcome = await runOn(monorepo);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("is not applicable when no workspace is declared", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
    expect(outcome.notApplicable).toBe("no workspace declaration detected");
  });

  it("is deterministic", async () => {
    const first = await runOn(broken);
    const second = await runOn(broken);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe("workspace declaration checks", () => {
  it("reports a name declared by two workspace packages", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "web" }),
      "apps/api/package.json": JSON.stringify({ name: "web" }),
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      problem: "duplicate-name",
      matched: "2",
    });
  });

  it("reports a glob that matches no package manifest", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      glob: "apps/*",
      problem: "empty-glob",
    });
  });

  it("ignores non-package directories under a wildcard package glob", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "web" }),
      "apps/docs/README.md": "# docs\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("reports a literal workspace path without a manifest", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/web"] }),
      "apps/web/README.md": "# web\n",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      glob: "apps/web",
      problem: "empty-glob",
      packages: "apps/web",
    });
  });

  it("accepts workspace: dependencies that a workspace provides", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { lib: "workspace:*" },
      }),
      "apps/lib/package.json": JSON.stringify({ name: "lib" }),
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("counts the root package as provided", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { "temp-project": "workspace:*" },
      }),
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("reports a workspace: range nothing provides", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { lib: "workspace:^1.0.0" },
      }),
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.message).toContain('"lib" via "workspace:^1.0.0"');
    expect(outcome.findings[0]?.evidence).toMatchObject({
      problem: "dangling-workspace-dependency",
      packages: "lib",
    });
  });

  it("ignores file: and link: protocols", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { lib: "file:../lib" },
        devDependencies: { other: "link:../other" },
      }),
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("skips negated globs", async () => {
    const root = await tempProject({
      "package.json": manifest({ workspaces: ["apps/*", "!apps/legacy"] }),
      "apps/web/package.json": JSON.stringify({ name: "web" }),
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("turns an invalid root manifest into a note", async () => {
    const root = await tempProject({ "package.json": "{ not json" });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe("package.json is not valid JSON");
  });

  it("still reports a root workspace: dependency without a declaration", async () => {
    const root = await tempProject({
      "package.json": manifest({ dependencies: { lib: "workspace:*" } }),
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.notApplicable).toBeUndefined();
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      problem: "dangling-workspace-dependency",
      packages: "lib",
    });
  });
});

describe("rule registry", () => {
  it("exposes RVT-WS-001 with stable metadata", () => {
    const rule = getRule("RVT-WS-001");

    expect(rule).toBe(ws001WorkspacesRule);
    expect(BUILTIN_RULES).toContain(ws001WorkspacesRule);
    expect(rule?.id).toMatch(RULE_ID_PATTERN);
    expect(rule?.title).toBe("Workspace declaration inconsistency");
    expect(rule?.category).toBe("workspace");
    expect(rule?.defaultSeverity).toBe("medium");
    expect(rule?.status).toBe("active");
    expect(rule?.since).toBe("0.2.0");
    expect(rule?.applicability.workspaces).toBe(true);
  });

  it("points at an existing document that names it", async () => {
    const document = await readFile(
      path.join(repoRoot, ws001WorkspacesRule.documentationPath),
      "utf8",
    );

    expect(document).toContain("RVT-WS-001");
  });
});
