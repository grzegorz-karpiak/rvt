import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { env001UndocumentedRule } from "../../../src/checks/env/env-001-undocumented.js";
import { getRule, listRuleSummaries } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const undocumented = path.join(repoRoot, "fixtures", "env-undocumented");
const documented = path.join(repoRoot, "fixtures", "env-documented");
const dynamic = path.join(repoRoot, "fixtures", "env-dynamic");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-env001-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

async function runOn(root: string, ignore?: readonly string[]): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return env001UndocumentedRule.run({
    root: detection.stack.root,
    stack: detection.stack,
    ...(ignore === undefined ? {} : { ignore }),
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-ENV-001 on fixtures", () => {
  it("reports one finding per undocumented name at its first reference", async () => {
    const outcome = await runOn(undocumented);

    expect(outcome.findings.map((finding) => finding.evidence.name)).toEqual([
      "API_TOKEN",
      "DATABASE_URL",
    ]);
    expect(outcome.findings[0]).toMatchObject({
      ruleId: "RVT-ENV-001",
      severity: "medium",
      category: "environment",
      location: { file: "src/index.ts", line: 3, column: 27 },
      evidence: { name: "API_TOKEN", firstReference: "src/index.ts:3", documented: false },
    });
    expect(outcome.findings[1]?.location).toMatchObject({ file: "src/index.ts", line: 4 });
    expect(outcome.note).toBeUndefined();
    for (const finding of outcome.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });

  it("reports nothing when every referenced name is documented", async () => {
    const outcome = await runOn(documented);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
    expect(outcome.notApplicable).toBeUndefined();
  });

  it("turns a dynamic access into a note instead of a finding", async () => {
    const outcome = await runOn(dynamic);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBe("dynamic environment access at src/index.ts:2");
  });

  it("does not apply without .env.example", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no .env.example at the project root");
  });
});

describe("RVT-ENV-001 ignore handling", () => {
  const files = {
    "package.json": JSON.stringify({ name: "env-ignore-fixture", private: true }),
    ".env.example": "DOCUMENTED=\n",
    "generated/secret.ts": "export const token = process.env.UNDOCUMENTED_TOKEN;\n",
    "src/index.ts": "export const value = process.env.DOCUMENTED;\n",
  };

  it("honors the effective ignore list passed through RuleContext", async () => {
    const root = await tempProject(files);

    expect((await runOn(root)).findings.map((finding) => finding.evidence.name)).toEqual([
      "UNDOCUMENTED_TOKEN",
    ]);
    expect((await runOn(root, ["generated"])).findings).toEqual([]);
  });
});

describe("RVT-ENV-001 metadata", () => {
  it("is registered with stable metadata and a real rule document", async () => {
    const rule = getRule("RVT-ENV-001");

    expect(rule).toBeDefined();
    expect(listRuleSummaries().map((summary) => summary.id)).toContain("RVT-ENV-001");
    expect(rule?.documentationPath).toBe("docs/rules/RVT-ENV-001.md");
    const document = await readFile(path.join(repoRoot, rule?.documentationPath ?? ""), "utf8");
    expect(document).toContain("RVT-ENV-001");
  });
});
