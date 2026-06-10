import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { pkg001ManifestRule } from "../../../src/checks/package/pkg-001-manifest.js";
import { BUILTIN_RULES, getRule, listRules } from "../../../src/core/registry/registry.js";
import { RULE_ID_PATTERN, type RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";
import type { StackModel } from "../../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const pkgInvalid = path.join(repoRoot, "fixtures", "pkg-invalid");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-pkg001-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

function manifestProject(manifest: unknown): Promise<string> {
  return tempProject({ "package.json": JSON.stringify(manifest) ?? "null" });
}

async function runOn(root: string): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return pkg001ManifestRule.run({ root: detection.stack.root, stack: detection.stack });
}

function expectValidFindings(outcome: RuleOutcome): void {
  for (const finding of outcome.findings) {
    expect(Value.Check(FindingSchema, finding)).toBe(true);
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-PKG-001 on fixtures", () => {
  it("reports no findings for fixtures/basic-ts", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
  });

  it("reports exactly the two invalid fields in fixtures/pkg-invalid", async () => {
    const outcome = await runOn(pkgInvalid);

    expect(outcome.findings).toEqual([
      {
        ruleId: "RVT-PKG-001",
        source: { type: "builtin", id: "rvt-core" },
        severity: "medium",
        category: "package-metadata",
        title: "Manifest version is not valid semver",
        message: 'package.json: "version" expected a valid semver string.',
        location: { file: "package.json" },
        evidence: {
          manifest: "package.json",
          field: "version",
          expected: "a valid semver string",
          actual: '"not-semver"',
        },
        recommendation: 'Set "version" to a semver string or "private": true.',
      },
      {
        ruleId: "RVT-PKG-001",
        source: { type: "builtin", id: "rvt-core" },
        severity: "medium",
        category: "package-metadata",
        title: 'Dependency field "devDependencies" has non-string values',
        message: 'package.json: "devDependencies" expected an object with string values.',
        location: { file: "package.json" },
        evidence: {
          manifest: "package.json",
          field: "devDependencies",
          expected: "an object with string values",
          actual: "typescript=5",
        },
        recommendation: 'Use string version specifiers in "devDependencies".',
      },
    ]);
    expectValidFindings(outcome);
  });

  it("is deterministic", async () => {
    const first = await runOn(pkgInvalid);
    const second = await runOn(pkgInvalid);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe("version validation", () => {
  it.each([
    ["1.0.0", true],
    ["0.0.4", true],
    ["1.2.3-beta.1", true],
    ["1.2.3+build.5", true],
    ["1.2.3-beta.11+exp.sha.5114f85", true],
    ["v1.0.0", false],
    ["1.0", false],
    ["01.0.0", false],
    ["^1.0.0", false],
    ["1.0.0.0", false],
    ["latest", false],
    ["", false],
  ])("treats %j as valid=%s", async (version, valid) => {
    const root = await manifestProject({ name: "temp-project", version });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    if (valid) {
      expect(outcome.findings).toEqual([]);
    } else {
      expect(outcome.findings).toHaveLength(1);
      expect(outcome.findings[0]?.evidence.field).toBe("version");
    }
  });

  it("skips the version check for private packages", async () => {
    const root = await manifestProject({
      name: "temp-project",
      version: "not-semver",
      private: true,
    });

    expect((await runOn(root)).findings).toEqual([]);
  });
});

describe("manifest field validation", () => {
  it("requires a non-empty name", async () => {
    for (const manifest of [
      { version: "1.0.0" },
      { name: "", version: "1.0.0" },
      { name: "   ", version: "1.0.0" },
      { name: 42, version: "1.0.0" },
    ]) {
      const outcome = await runOn(await manifestProject(manifest));
      expectValidFindings(outcome);
      expect(outcome.findings).toHaveLength(1);
      expect(outcome.findings[0]?.evidence.field).toBe("name");
    }
  });

  it("reports a missing name with actual 'missing'", async () => {
    const outcome = await runOn(await manifestProject({ version: "1.0.0" }));
    expect(outcome.findings[0]?.evidence.actual).toBe("missing");
    expect(outcome.findings[0]?.title).toBe("Manifest name is missing or empty");
  });

  it("rejects dependency fields that are not objects", async () => {
    const root = await manifestProject({
      name: "temp-project",
      version: "1.0.0",
      dependencies: [],
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.field).toBe("dependencies");
    expect(outcome.findings[0]?.evidence.actual).toBe("[]");
    expect(outcome.findings[0]?.title).toBe('Dependency field "dependencies" is not an object');
  });

  it("reports non-string dependency values once per field", async () => {
    const root = await manifestProject({
      name: "temp-project",
      version: "1.0.0",
      peerDependencies: { a: 1, b: true },
      optionalDependencies: { c: "1.0.0" },
    });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.field).toBe("peerDependencies");
    expect(outcome.findings[0]?.evidence.actual).toBe("a=1, b=true");
  });

  it("accepts both workspace declaration shapes", async () => {
    for (const workspaces of [["packages/*"], { packages: ["apps/*"] }]) {
      const root = await manifestProject({ name: "temp-project", version: "1.0.0", workspaces });
      expect((await runOn(root)).findings).toEqual([]);
    }
  });

  it("rejects other workspace shapes", async () => {
    for (const workspaces of ["packages/*", { packages: [1] }, { dirs: ["packages/*"] }]) {
      const root = await manifestProject({ name: "temp-project", version: "1.0.0", workspaces });
      const outcome = await runOn(root);
      expect(outcome.findings).toHaveLength(1);
      expect(outcome.findings[0]?.evidence.field).toBe("workspaces");
    }
  });

  it("reports unparseable JSON without echoing its content", async () => {
    const root = await tempProject({ "package.json": '{ "token": "secret-value", ' });
    const outcome = await runOn(root);

    expectValidFindings(outcome);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.field).toBe("$");
    expect(outcome.findings[0]?.evidence.actual).toBe("unparseable JSON");
    expect(JSON.stringify(outcome)).not.toContain("secret-value");
  });

  it("reports a non-object JSON document", async () => {
    const outcome = await runOn(await tempProject({ "package.json": "[]" }));

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.actual).toBe("an array");
  });

  it("bounds long evidence values", async () => {
    const longName = "x".repeat(500);
    const outcome = await runOn(
      await manifestProject({ name: "temp-project", version: "1.0.0", workspaces: longName }),
    );

    const actual = outcome.findings[0]?.evidence.actual;
    expect(actual).toBeDefined();
    expect(String(actual).length).toBeLessThanOrEqual(120);
    expect(String(actual).endsWith("...")).toBe(true);
  });
});

describe("missing or unreadable manifests", () => {
  function stackFor(root: string): StackModel {
    return {
      root,
      packageManagers: [],
      workspaces: [{ id: ".", path: ".", kind: "root" }],
      applications: [],
      infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
      ambiguity: [],
    };
  }

  it("notes a workspace without package.json instead of emitting a finding", async () => {
    const root = await tempProject();
    const outcome = await pkg001ManifestRule.run({ root, stack: stackFor(root) });

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("no package.json");
  });

  it("notes an unreadable manifest instead of crashing", async () => {
    const root = await tempProject();
    await mkdir(path.join(root, "package.json"));
    const outcome = await pkg001ManifestRule.run({ root, stack: stackFor(root) });

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("cannot read package.json");
  });
});

describe("rule registry", () => {
  it("exposes RVT-PKG-001 with stable metadata", () => {
    const rule = getRule("RVT-PKG-001");

    expect(rule).toBe(pkg001ManifestRule);
    expect(listRules()).toContain(pkg001ManifestRule);
    expect(BUILTIN_RULES[0]).toBe(pkg001ManifestRule);
    expect(rule?.title).toBe("Invalid package manifest structure");
    expect(rule?.category).toBe("package-metadata");
    expect(rule?.defaultSeverity).toBe("medium");
    expect(rule?.status).toBe("active");
    expect(rule?.applicability).toEqual({ files: ["package.json"], workspaces: true });
  });

  it("keeps rule ids unique and well-formed", () => {
    const ids = BUILTIN_RULES.map((rule) => rule.id);

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(RULE_ID_PATTERN);
    }
  });

  it("points every rule at an existing document that names it", async () => {
    for (const rule of BUILTIN_RULES) {
      const document = await readFile(path.join(repoRoot, rule.documentationPath), "utf8");
      expect(document).toContain(rule.id);
      for (const text of [rule.description, rule.rationale, rule.detection, rule.limitations]) {
        expect(text.trim()).not.toBe("");
      }
    }
  });

  it("returns undefined for an unknown rule id", () => {
    expect(getRule("RVT-NOPE-999")).toBeUndefined();
  });
});
