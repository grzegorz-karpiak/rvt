import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { env002ComposeEnvRule } from "../../../src/checks/env/env-002-compose-env.js";
import { getRule } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const composeEnv = path.join(repoRoot, "fixtures", "compose-env");
const composeDocumented = path.join(repoRoot, "fixtures", "compose-env-documented");

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-env002-"));
  tempDirs.push(root);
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
  return env002ComposeEnvRule.run({ root: detection.stack.root, stack: detection.stack });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-ENV-002 on fixtures", () => {
  it("reports one finding per undocumented Compose key and never a value", async () => {
    const outcome = await runOn(composeEnv);

    expect(
      outcome.findings.map((finding) => `${finding.evidence.service}:${finding.evidence.key}`),
    ).toEqual(["web:API_TOKEN", "worker:WORKER_TOKEN"]);
    expect(outcome.findings[0]).toMatchObject({
      ruleId: "RVT-ENV-002",
      severity: "medium",
      category: "environment",
      location: { file: "docker-compose.yml", line: 6 },
      evidence: {
        service: "web",
        key: "API_TOKEN",
        composeFile: "docker-compose.yml",
        documented: false,
      },
    });
    expect(outcome.findings[1]?.location).toMatchObject({ file: "docker-compose.yml", line: 11 });
    expect(outcome.note).toBeUndefined();
    for (const finding of outcome.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain("compose-Secret-Sentinel");
    expect(serialized).not.toContain("another-Secret-Sentinel");
  });

  it("reports nothing when every Compose key is documented", async () => {
    const outcome = await runOn(composeDocumented);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toBeUndefined();
    expect(outcome.notApplicable).toBeUndefined();
  });

  it("does not apply without a Compose file", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no Docker Compose file detected");
  });
});

describe("RVT-ENV-002 failure handling", () => {
  it("does not apply when Compose exists but .env.example does not", async () => {
    const root = await tempProject({
      "package.json": JSON.stringify({ name: "compose-only", private: true }),
      "compose.yaml": "services:\n  web:\n    environment: [API_URL]\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no .env.example at the project root");
  });

  it("turns invalid YAML into a bounded note, not a crash", async () => {
    const root = await tempProject({
      "package.json": JSON.stringify({ name: "compose-broken", private: true }),
      ".env.example": "API_URL=\n",
      "compose.yaml": "services:\n  web:\n    environment: [API_URL\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toMatch(/^compose\.yaml: invalid YAML \(line \d+\)$/);
  });
});

describe("RVT-ENV-002 metadata", () => {
  it("is registered with stable metadata and a real rule document", async () => {
    const rule = getRule("RVT-ENV-002");

    expect(rule).toBeDefined();
    expect(rule?.title).toBe("Compose environment name not documented");
    expect(rule?.documentationPath).toBe("docs/rules/RVT-ENV-002.md");
    const document = await readFile(path.join(repoRoot, rule?.documentationPath ?? ""), "utf8");
    expect(document).toContain("RVT-ENV-002");
  });
});
