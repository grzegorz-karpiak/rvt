import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { pkg003NodeVersionRule } from "../../../src/checks/package/pkg-003-node-version.js";
import { BUILTIN_RULES, getRule } from "../../../src/core/registry/registry.js";
import { RULE_ID_PATTERN, type RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const monorepo = path.join(repoRoot, "fixtures", "monorepo-pnpm");
const mismatch = path.join(repoRoot, "fixtures", "node-version-mismatch");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-pkg003-"));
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
  return pkg003NodeVersionRule.run({ root: detection.stack.root, stack: detection.stack });
}

function expectValidFindings(outcome: RuleOutcome): void {
  for (const finding of outcome.findings) {
    expect(Value.Check(FindingSchema, finding)).toBe(true);
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-PKG-003 on fixtures", () => {
  it("reports exactly one medium finding in fixtures/node-version-mismatch", async () => {
    const outcome = await runOn(mismatch);

    expect(outcome.findings).toEqual([
      {
        ruleId: "RVT-PKG-003",
        source: { type: "builtin", id: "rvt-core" },
        severity: "medium",
        category: "package-metadata",
        title: "Node version declaration does not satisfy engines.node",
        message: '.nvmrc declares Node 22, which does not satisfy engines.node ">=24".',
        location: { file: ".nvmrc" },
        evidence: {
          engines: ">=24",
          declaredFile: ".nvmrc",
          declaredVersion: "22",
          satisfies: false,
        },
        recommendation: "Align the version pin with engines.node or widen the engines range.",
      },
    ]);
    expect(outcome.note).toBeUndefined();
    expectValidFindings(outcome);
  });

  it("reports nothing when engines.node has no pin to compare with", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("reports nothing for a monorepo without node version declarations", async () => {
    const outcome = await runOn(monorepo);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("is deterministic", async () => {
    const first = await runOn(mismatch);
    const second = await runOn(mismatch);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe("node version consistency", () => {
  it("accepts an exact pin inside the engines range", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=22" } }),
      ".nvmrc": "22.1.0\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("accepts a major-only pin inside the engines range", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=22" } }),
      ".nvmrc": "22\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("reports an exact pin outside the engines range", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=24" } }),
      ".nvmrc": "22.1.0\n",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.message).toBe(
      '.nvmrc declares Node 22.1.0, which does not satisfy engines.node ">=24".',
    );
  });

  it("falls back to .node-version when .nvmrc is absent", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=24" } }),
      ".node-version": "22\n",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.location).toEqual({ file: ".node-version" });
    expect(outcome.findings[0]?.evidence.declaredFile).toBe(".node-version");
  });

  it("prefers .nvmrc over .node-version", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=24" } }),
      ".nvmrc": "24\n",
      ".node-version": "22\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("handles CRLF pin files", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=24" } }),
      ".nvmrc": "22\r\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.declaredVersion).toBe("22");
  });

  it("notes an unsupported engines range instead of failing", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: "lts/*" } }),
      ".nvmrc": "22\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe('unsupported engines.node range "lts/*" in package.json');
  });

  it("notes an unsupported pin instead of failing", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=22" } }),
      ".nvmrc": "lts/*\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe('unsupported Node version "lts/*" in .nvmrc');
  });

  it("notes a non-string engines.node", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: 22 } }),
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe("engines.node in package.json is not a non-empty string");
  });

  it("notes an empty pin file", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=22" } }),
      ".nvmrc": "\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe(".nvmrc is empty");
  });

  it("notes an unreadable pin file instead of crashing", async () => {
    const root = await tempProject({ "package.json": manifest({ engines: { node: ">=22" } }) });
    await mkdir(path.join(root, ".nvmrc"));
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe("cannot read .nvmrc (EISDIR)");
  });

  it("reports a mismatch inside a workspace with the workspace path", async () => {
    const root = await monorepoProject({
      "apps/web/package.json": JSON.stringify({
        name: "web",
        private: true,
        engines: { node: ">=24" },
      }),
      "apps/web/.nvmrc": "22\n",
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.location).toEqual({ file: "apps/web/.nvmrc" });
    expect(outcome.findings[0]?.message).toBe(
      'apps/web/.nvmrc declares Node 22, which does not satisfy engines.node ">=24".',
    );
  });

  it("does not inherit engines from the root into a workspace", async () => {
    const root = await tempProject({
      "package.json": manifest({ engines: { node: ">=24" }, workspaces: ["apps/*"] }),
      "apps/web/package.json": JSON.stringify({ name: "web", private: true }),
      "apps/web/.nvmrc": "22\n",
    });
    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });
});

describe("rule registry", () => {
  it("exposes RVT-PKG-003 with stable metadata", () => {
    const rule = getRule("RVT-PKG-003");

    expect(rule).toBe(pkg003NodeVersionRule);
    expect(BUILTIN_RULES).toContain(pkg003NodeVersionRule);
    expect(rule?.id).toMatch(RULE_ID_PATTERN);
    expect(rule?.title).toBe("Node version declaration does not satisfy engines.node");
    expect(rule?.category).toBe("package-metadata");
    expect(rule?.defaultSeverity).toBe("medium");
    expect(rule?.status).toBe("active");
    expect(rule?.since).toBe("0.2.0");
    expect(rule?.applicability.workspaces).toBe(true);
    expect(rule?.applicability.files).toContain(".nvmrc");
  });

  it("points at an existing document that names it", async () => {
    const document = await readFile(
      path.join(repoRoot, pkg003NodeVersionRule.documentationPath),
      "utf8",
    );

    expect(document).toContain("RVT-PKG-003");
  });
});
