import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { knipAdapter } from "../../src/adapters/knip/index.js";
import { pkg001ManifestRule } from "../../src/checks/package/pkg-001-manifest.js";
import type { RuleDefinition, RuleOutcome } from "../../src/core/registry/types.js";
import { type AssembleInput, assembleReport } from "../../src/core/report/assemble.js";
import { validateResultEnvelope } from "../../src/core/result/envelope.js";
import type { CheckExecution, Finding } from "../../src/core/result/types.js";
import type { ToolRun } from "../../src/core/scheduler/execute.js";
import type { SkippedTool } from "../../src/core/scheduler/select.js";
import { detectStack } from "../../src/core/stack/detect.js";
import type { StackModel } from "../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const pkgInvalid = path.join(repoRoot, "fixtures", "pkg-invalid");

const stack: StackModel = {
  root: "/repo",
  packageManagers: [],
  workspaces: [{ id: ".", path: ".", kind: "root" }],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

const baseInput: AssembleInput = {
  rvtVersion: "0.1.0-test",
  root: "/repo",
  stack,
  runs: [],
  startedAt: "2026-12-16T09:00:00.000Z",
  durationMs: 7,
};

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "RVT-TEST-001",
    source: { type: "builtin", id: "rvt-core" },
    severity: "medium",
    category: "package-metadata",
    title: "Test finding",
    message: "Test finding message.",
    evidence: {},
    ...overrides,
  };
}

function fakeRule(id = "RVT-TEST-001"): RuleDefinition {
  return {
    id,
    title: "Test rule",
    category: "package-metadata",
    defaultSeverity: "medium",
    description: "Test rule description.",
    rationale: "Test rule rationale.",
    detection: "Test rule detection.",
    limitations: "Test rule limitations.",
    applicability: {},
    documentationPath: "docs/rules/RVT-TEST-001.md",
    since: "0.1.0",
    status: "active",
    run: async () => ({ findings: [] }),
  };
}

function run(rule: RuleDefinition, outcome: RuleOutcome): AssembleInput["runs"][number] {
  return { rule, outcome, durationMs: 2 };
}

async function detectFixture(root: string): Promise<{ stack: StackModel; outcome: RuleOutcome }> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected ${root} to be a supported project, got ${detection.code}`);
  }
  const outcome = await pkg001ManifestRule.run({
    root: detection.stack.root,
    stack: detection.stack,
  });
  return { stack: detection.stack, outcome };
}

describe("assembleReport", () => {
  it("maps a clean rule outcome to a passed check", () => {
    const envelope = assembleReport({ ...baseInput, runs: [run(fakeRule(), { findings: [] })] });

    expect(envelope.checks).toEqual([
      {
        checkId: "builtin:RVT-TEST-001",
        kind: "builtin",
        status: "passed",
        scope: { type: "repository" },
        findings: [],
        durationMs: 2,
      },
    ]);
    expect(envelope.findings).toEqual([]);
    expect(envelope.run).toEqual({
      profile: "quick",
      failOn: "high",
      root: "/repo",
      startedAt: "2026-12-16T09:00:00.000Z",
      durationMs: 7,
      config: { path: null, source: "defaults", hash: null },
      exitCode: 0,
      status: "passed",
    });
    expect(envelope.schemaVersion).toBe("1.0");
    expect(envelope.rvtVersion).toBe("0.1.0-test");
    expect(envelope.stack).toBe(stack);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("maps findings to a failed check and warns below the threshold", () => {
    const medium = finding();
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [medium] })],
    });

    expect(envelope.checks[0]?.status).toBe("failed");
    expect(envelope.checks[0]?.findings).toEqual([medium]);
    expect(envelope.findings).toEqual([medium]);
    expect(envelope.run.status).toBe("passed_with_warnings");
    expect(envelope.run.exitCode).toBe(0);
    expect(envelope.summary.findings).toMatchObject({ total: 1, blocking: 0 });
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("maps a note to unavailable with the note as its reason", () => {
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [], note: "cannot read package.json (EACCES)" })],
    });

    expect(envelope.checks[0]).toMatchObject({
      status: "unavailable",
      reason: "cannot read package.json (EACCES)",
      findings: [],
    });
    expect(envelope.run.status).toBe("passed_with_warnings");
    expect(envelope.run.exitCode).toBe(0);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("maps notApplicable to not_applicable without making it a warning", () => {
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [], notApplicable: "no Dockerfile" })],
    });

    expect(envelope.checks[0]).toMatchObject({
      status: "not_applicable",
      reason: "no Dockerfile",
      findings: [],
    });
    expect(envelope.run.status).toBe("passed");
    expect(envelope.run.exitCode).toBe(0);
    expect(envelope.summary.checks.byStatus.not_applicable).toBe(1);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("keeps a note and findings ahead of notApplicable", () => {
    const medium = finding();
    const withNote = assembleReport({
      ...baseInput,
      runs: [
        run(fakeRule(), {
          findings: [],
          note: "cannot read package.json (EACCES)",
          notApplicable: "no Dockerfile",
        }),
      ],
    });
    const withFindings = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [medium], notApplicable: "no Dockerfile" })],
    });

    expect(withNote.checks[0]).toMatchObject({
      status: "unavailable",
      reason: "cannot read package.json (EACCES)",
    });
    expect(withFindings.checks[0]).toMatchObject({ status: "failed" });
  });

  it("blocks when failOn is reached", () => {
    const high = finding({ severity: "high" });
    const envelope = assembleReport({
      ...baseInput,
      failOn: "high",
      runs: [run(fakeRule(), { findings: [high] })],
    });

    expect(envelope.run.status).toBe("blocked");
    expect(envelope.run.exitCode).toBe(1);
    expect(envelope.summary.findings.blocking).toBe(1);
    expect(validateResultEnvelope(envelope, { failOn: "high" })).toEqual([]);
  });

  it("sorts checks by registry order regardless of the run order", () => {
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [] }), run(pkg001ManifestRule, { findings: [] })],
    });

    expect(envelope.checks.map((check) => check.checkId)).toEqual([
      "builtin:RVT-PKG-001",
      "builtin:RVT-TEST-001",
    ]);
  });

  it("flattens findings from every check and sorts them by severity", () => {
    const medium = finding();
    const critical = finding({ ruleId: "RVT-TEST-001", severity: "critical", title: "Critical" });
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(fakeRule(), { findings: [medium, critical] })],
    });

    expect(envelope.findings.map((entry) => entry.title)).toEqual(["Critical", "Test finding"]);
    expect(envelope.checks[0]?.findings.map((entry) => entry.title)).toEqual([
      "Critical",
      "Test finding",
    ]);
  });

  it("keeps the profile override", () => {
    const envelope = assembleReport({
      ...baseInput,
      profile: "ci",
      runs: [run(fakeRule(), { findings: [] })],
    });

    expect(envelope.run.profile).toBe("ci");
  });

  it("is deterministic for identical input", () => {
    const input: AssembleInput = {
      ...baseInput,
      runs: [
        run(fakeRule(), { findings: [finding({ title: "b" }), finding({ title: "a" })] }),
        run(pkg001ManifestRule, { findings: [] }),
      ],
    };

    expect(JSON.stringify(assembleReport(input))).toBe(JSON.stringify(assembleReport(input)));
  });

  it("does not mutate the input runs or their findings", () => {
    const findings = [finding({ title: "low", severity: "low" }), finding({ title: "high" })];
    const runs = [run(fakeRule(), { findings })];
    const inputOrder = findings.map((entry) => entry.title);

    const envelope = assembleReport({ ...baseInput, runs });

    expect(runs[0]?.outcome.findings).toBe(findings);
    expect(findings.map((entry) => entry.title)).toEqual(inputOrder);
    expect(envelope.checks[0]?.findings).not.toBe(findings);
  });

  it("assembles fixtures/basic-ts into a valid passed envelope", async () => {
    const fixture = await detectFixture(basicTs);
    const envelope = assembleReport({
      ...baseInput,
      root: fixture.stack.root,
      stack: fixture.stack,
      runs: [{ rule: pkg001ManifestRule, outcome: fixture.outcome, durationMs: 1 }],
    });

    expect(envelope.run.status).toBe("passed");
    expect(envelope.findings).toEqual([]);
    expect(envelope.summary.checks.total).toBe(1);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("assembles fixtures/pkg-invalid into a warnings envelope with both findings", async () => {
    const fixture = await detectFixture(pkgInvalid);
    const envelope = assembleReport({
      ...baseInput,
      root: fixture.stack.root,
      stack: fixture.stack,
      runs: [{ rule: pkg001ManifestRule, outcome: fixture.outcome, durationMs: 1 }],
    });

    expect(envelope.checks[0]?.status).toBe("failed");
    expect(envelope.findings).toHaveLength(2);
    expect(envelope.run.status).toBe("passed_with_warnings");
    expect(envelope.run.exitCode).toBe(0);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });
});

function toolExecution(overrides: Partial<CheckExecution> = {}): CheckExecution {
  return {
    checkId: "tool:knip",
    kind: "tool",
    status: "passed",
    scope: { type: "repository" },
    findings: [],
    durationMs: 5,
    tool: { name: "knip", version: "6.0.0" },
    ...overrides,
  };
}

function toolRun(overrides: Partial<CheckExecution> = {}): ToolRun {
  return { adapter: knipAdapter, execution: toolExecution(overrides) };
}

describe("assembleReport with tool checks", () => {
  it("orders tool checks after the built-in rules", () => {
    const envelope = assembleReport({
      ...baseInput,
      runs: [run(pkg001ManifestRule, { findings: [] })],
      toolRuns: [toolRun()],
    });

    expect(envelope.checks.map((check) => check.checkId)).toEqual([
      "builtin:RVT-PKG-001",
      "tool:knip",
    ]);
    expect(envelope.checks[1]?.kind).toBe("tool");
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("renders an excluded tool as skipped with its reason", () => {
    const skippedTools: SkippedTool[] = [
      { adapter: knipAdapter, reason: 'not included in profile "quick"' },
    ];
    const envelope = assembleReport({ ...baseInput, skippedTools });

    expect(envelope.checks).toEqual([
      {
        checkId: "tool:knip",
        kind: "tool",
        status: "skipped",
        scope: { type: "repository" },
        reason: 'not included in profile "quick"',
        findings: [],
        durationMs: 0,
      },
    ]);
    expect(envelope.run.status).toBe("passed_with_warnings");
    expect(envelope.run.exitCode).toBe(0);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("makes the run incomplete when a required tool is unavailable", () => {
    const envelope = assembleReport({
      ...baseInput,
      toolRuns: [
        toolRun({
          status: "unavailable",
          reason: "Knip executable not found on PATH",
        }),
      ],
      requiredChecks: ["tool:knip"],
    });

    expect(envelope.checks[0]?.status).toBe("unavailable");
    expect(envelope.run.status).toBe("incomplete");
    expect(envelope.run.exitCode).toBe(2);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("does not penalize a required tool that answered", () => {
    const envelope = assembleReport({
      ...baseInput,
      toolRuns: [toolRun()],
      requiredChecks: ["tool:knip"],
    });

    expect(envelope.run.status).toBe("passed");
    expect(envelope.run.exitCode).toBe(0);
  });

  it("sorts tool findings with the rest of the report", () => {
    const low = finding({ severity: "low", title: "Low tool finding" });
    const high = finding({ severity: "high", title: "High tool finding" });
    const envelope = assembleReport({
      ...baseInput,
      toolRuns: [toolRun({ status: "failed", findings: [low, high] })],
    });

    expect(envelope.findings.map((entry) => entry.title)).toEqual([
      "High tool finding",
      "Low tool finding",
    ]);
    expect(envelope.checks[0]?.findings.map((entry) => entry.title)).toEqual([
      "High tool finding",
      "Low tool finding",
    ]);
    expect(envelope.run.status).toBe("blocked");
    expect(envelope.run.exitCode).toBe(1);
  });
});
