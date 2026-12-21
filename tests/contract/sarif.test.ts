import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import { type ExitCode, type ResultEnvelope, summarize } from "../../src/core/result/envelope.js";
import type { CheckExecution, Finding, OverallStatus } from "../../src/core/result/types.js";
import type { StackModel } from "../../src/core/stack/model.js";
import { renderSarif, SARIF_FINGERPRINT_KEY, sarifLog } from "../../src/reporters/sarif.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const officialSchema = JSON.parse(
  readFileSync(path.join(repoRoot, "schema/sarif-2.1.0.schema.json"), "utf8"),
) as Record<string, unknown>;

const stack: StackModel = {
  root: "/repo",
  packageManagers: [{ name: "pnpm", evidence: [] }],
  languages: [{ name: "typescript", evidence: [] }],
  workspaces: [{ id: ".", name: "example", path: ".", kind: "root", packageManager: "pnpm" }],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

const locatedHigh: Finding = {
  ruleId: "custom:scanner:SC-001",
  source: { type: "tool", id: "fake-scanner", nativeRuleId: "SC-001" },
  severity: "high",
  category: "tool",
  title: "Unsafe eval",
  message: "Avoid eval().",
  location: { file: "src/index.ts", line: 3, column: 1, endLine: 3, endColumn: 12 },
  evidence: {},
};

const locatedMedium: Finding = {
  ruleId: "RVT-DOCKER-001",
  source: { type: "builtin", id: "rvt-core" },
  severity: "medium",
  category: "docker",
  title: "Port mismatch",
  message: "The app listens on 8080 but only 3000 is exposed.",
  location: { file: "Dockerfile", line: 9 },
  evidence: {},
};

const unlocated: Finding = {
  ruleId: "RVT-WS-001",
  source: { type: "builtin", id: "rvt-core" },
  severity: "low",
  category: "workspace",
  title: "Workspace note",
  message: "No workspace declaration detected.",
  evidence: {},
};

function check(overrides: Partial<CheckExecution> & Pick<CheckExecution, "checkId" | "status">) {
  return {
    kind: "builtin" as const,
    scope: { type: "repository" as const },
    findings: [],
    durationMs: 1,
    ...overrides,
  } satisfies CheckExecution;
}

function envelope(findings: Finding[], status: OverallStatus, exitCode: ExitCode): ResultEnvelope {
  const checks = [
    check({ checkId: "builtin:RVT-DOCKER-001", status: "failed", findings: [locatedMedium] }),
    check({ checkId: "tool:scanner", kind: "tool", status: "failed", findings: [locatedHigh] }),
    check({ checkId: "builtin:RVT-WS-001", status: "failed", findings: [unlocated] }),
  ];
  return {
    schemaVersion: "1.0",
    rvtVersion: "0.1.0-test",
    run: {
      profile: "ci",
      root: "/repo",
      startedAt: "2026-12-21T09:00:00.000Z",
      durationMs: 12,
      config: { path: null, source: "defaults", hash: null },
      exitCode,
      status,
    },
    stack,
    checks,
    findings,
    summary: summarize(checks, findings),
  };
}

const report = envelope([locatedHigh, locatedMedium, unlocated], "blocked", 1);

describe("SARIF reporter", () => {
  it("validates against the official SARIF 2.1.0 schema", () => {
    // The official schema has one pattern that only compiles without the
    // unicode flag, and declares formats we do not need to enforce.
    const ajv = new Ajv({
      strict: false,
      allErrors: true,
      unicodeRegExp: false,
      validateFormats: false,
    });
    const validate = ajv.compile(officialSchema);

    const valid = validate(sarifLog(report));

    expect(validate.errors).toBeNull();
    expect(valid).toBe(true);
  });

  it("emits only findings with a real location", () => {
    const log = sarifLog(report) as {
      runs: Array<{ results: Array<{ ruleId: string }> }>;
    };
    const ruleIds = log.runs[0]?.results.map((result) => result.ruleId);

    expect(ruleIds).toEqual(["custom:scanner:SC-001", "RVT-DOCKER-001"]);
  });

  it("maps severity to the SARIF level", () => {
    const log = sarifLog(report) as {
      runs: Array<{ results: Array<{ ruleId: string; level: string }> }>;
    };
    const levels = Object.fromEntries(
      (log.runs[0]?.results ?? []).map((result) => [result.ruleId, result.level]),
    );

    expect(levels).toEqual({
      "custom:scanner:SC-001": "error",
      "RVT-DOCKER-001": "warning",
    });
  });

  it("preserves the source metadata of an external tool", () => {
    const log = sarifLog(report) as {
      runs: Array<{
        results: Array<{ ruleId: string; properties: Record<string, unknown> }>;
      }>;
    };
    const result = log.runs[0]?.results.find((entry) => entry.ruleId === "custom:scanner:SC-001");

    expect(result?.properties).toMatchObject({
      sourceType: "tool",
      sourceId: "fake-scanner",
      nativeRuleId: "SC-001",
      severity: "high",
      category: "tool",
    });
  });

  it("describes the tool and its rules", () => {
    const log = sarifLog(report) as {
      version: string;
      runs: Array<{
        tool: { driver: { name: string; version: string; rules: Array<{ id: string }> } };
      }>;
    };

    expect(log.version).toBe("2.1.0");
    expect(log.runs[0]?.tool.driver.name).toBe("rvt");
    expect(log.runs[0]?.tool.driver.version).toBe("0.1.0-test");
    expect(log.runs[0]?.tool.driver.rules.map((rule) => rule.id)).toEqual([
      "custom:scanner:SC-001",
      "RVT-DOCKER-001",
    ]);
  });

  it("keeps fingerprints stable across runs", () => {
    const first = renderSarif(report);
    const second = renderSarif(report);

    expect(first).toBe(second);
    const log = JSON.parse(first) as {
      runs: Array<{ results: Array<{ partialFingerprints: Record<string, string> }> }>;
    };
    for (const result of log.runs[0]?.results ?? []) {
      expect(result.partialFingerprints[SARIF_FINGERPRINT_KEY]).toMatch(/^[0-9a-f]{32}$/);
    }
    const fingerprints = (log.runs[0]?.results ?? []).map(
      (result) => result.partialFingerprints[SARIF_FINGERPRINT_KEY],
    );
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it("omits the region when the finding has no line", () => {
    const noLine = envelope([{ ...locatedMedium, location: { file: "Dockerfile" } }], "blocked", 1);
    const log = sarifLog(noLine) as {
      runs: Array<{
        results: Array<{ locations: Array<{ physicalLocation: Record<string, unknown> }> }>;
      }>;
    };

    expect(log.runs[0]?.results[0]?.locations[0]?.physicalLocation).toEqual({
      artifactLocation: { uri: "Dockerfile" },
    });
  });

  it("writes one pretty JSON document with a trailing newline", () => {
    const output = renderSarif(report);

    expect(output.startsWith('{\n  "$schema":')).toBe(true);
    expect(output.endsWith("\n")).toBe(true);
  });
});
