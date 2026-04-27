import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  type ContractViolation,
  type ResultEnvelope,
  ResultEnvelopeSchema,
  summarize,
  validateResultEnvelope,
} from "../../src/core/result/envelope.js";
import type { CheckExecution, CheckStatus, Finding } from "../../src/core/result/types.js";
import { renderResultJsonSchema } from "../../src/schema/result.js";

/**
 * The committed schema is a generated artifact: when this test fails on drift,
 * regenerate it with `pnpm vitest run tests/contract/result-schema.test.ts -u`.
 */
const SCHEMA_PATH = "../../schema/rvt-result.schema.json";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "RVT-PKG-001",
    source: { type: "builtin", id: "rvt-core" },
    severity: "high",
    category: "package-metadata",
    title: "Root manifest is missing a name",
    message: "package.json has no name field.",
    evidence: { file: "package.json" },
    ...overrides,
  };
}

function checkExecution(overrides: Partial<CheckExecution> = {}): CheckExecution {
  return {
    checkId: "builtin:RVT-PKG-001",
    kind: "builtin",
    status: "passed",
    scope: { type: "repository" },
    findings: [],
    durationMs: 3,
    ...overrides,
  };
}

const baseRun: ResultEnvelope["run"] = {
  profile: "quick",
  root: "/repo",
  startedAt: "2026-12-15T10:00:00.000Z",
  durationMs: 10,
  config: { path: null, source: "defaults", hash: null },
  exitCode: 0,
  status: "passed",
};

function emptyEnvelope(): ResultEnvelope {
  return {
    schemaVersion: "1.0",
    rvtVersion: "0.1.0",
    run: baseRun,
    stack: {
      root: "/repo",
      packageManagers: [],
      workspaces: [],
      applications: [],
      infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
      ambiguity: [],
    },
    checks: [],
    findings: [],
    summary: summarize([], []),
  };
}

/** Builds a self-consistent envelope: findings and summary are derived from the checks. */
function envelopeWith(
  checks: CheckExecution[],
  run: Partial<ResultEnvelope["run"]> = {},
): ResultEnvelope {
  const findings = checks.flatMap((check) => check.findings);
  return {
    ...emptyEnvelope(),
    checks,
    findings,
    run: { ...baseRun, ...run },
    summary: summarize(checks, findings),
  };
}

function paths(violations: ContractViolation[]): string[] {
  return violations.map((violation) => violation.path);
}

describe("result contract v1", () => {
  it("matches the committed JSON Schema", async () => {
    await expect(renderResultJsonSchema()).toMatchFileSnapshot(SCHEMA_PATH);
  });

  it("accepts a complete envelope and agrees with the schema", () => {
    const checks = [
      checkExecution({ status: "failed", findings: [finding({ severity: "low" })] }),
      checkExecution({
        checkId: "tool:knip",
        kind: "tool",
        status: "skipped",
        reason: "knip is not installed",
        tool: { name: "knip" },
      }),
      checkExecution({
        checkId: "builtin:RVT-DOCKER-001",
        status: "not_applicable",
        reason: "no Dockerfile detected",
      }),
    ];
    const envelope = envelopeWith(checks, { status: "passed_with_warnings", exitCode: 0 });

    expect(Value.Check(ResultEnvelopeSchema, envelope)).toBe(true);
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });

  it("summarizes checks by status and findings by severity", () => {
    const checks = [
      checkExecution(),
      checkExecution({
        status: "failed",
        findings: [finding({ severity: "critical" }), finding({ severity: "medium" })],
      }),
      checkExecution({ status: "skipped", reason: "profile" }),
    ];
    const findings = checks.flatMap((check) => check.findings);

    expect(summarize(checks, findings, "high")).toEqual({
      checks: {
        total: 3,
        byStatus: {
          passed: 1,
          failed: 1,
          skipped: 1,
          not_applicable: 0,
          unavailable: 0,
          error: 0,
        },
      },
      findings: {
        total: 2,
        blocking: 1,
        bySeverity: { info: 0, low: 0, medium: 1, high: 0, critical: 1 },
      },
    });
    expect(summarize(checks, findings, "medium").findings.blocking).toBe(2);
  });

  describe("rejects malformed envelopes", () => {
    const valid = emptyEnvelope();
    const cases: Array<[string, unknown]> = [
      ["an unsupported schemaVersion", { ...valid, schemaVersion: "2.0" }],
      ["an unknown overall status", { ...valid, run: { ...valid.run, status: "ok" } }],
      ["an exit code outside 0|1|2", { ...valid, run: { ...valid.run, exitCode: 3 } }],
      ["a negative duration", { ...valid, run: { ...valid.run, durationMs: -1 } }],
      [
        "an unknown check status",
        {
          ...valid,
          checks: [{ ...checkExecution(), status: "done" }],
        },
      ],
      ["an extra top-level property", { ...valid, extra: true }],
    ];

    for (const [name, value] of cases) {
      it(name, () => {
        expect(validateResultEnvelope(value).length).toBeGreaterThan(0);
      });
    }
  });

  describe("enforces semantic invariants", () => {
    it('rejects a "passed" check that carries findings', () => {
      const envelope = envelopeWith([checkExecution({ findings: [finding()] })]);
      expect(paths(validateResultEnvelope(envelope))).toContain("/checks/0");
    });

    it('rejects a "failed" check without findings', () => {
      const envelope = envelopeWith([checkExecution({ status: "failed" })]);
      expect(paths(validateResultEnvelope(envelope))).toContain("/checks/0");
    });

    const reasonRequired: CheckStatus[] = ["skipped", "not_applicable", "unavailable", "error"];
    for (const status of reasonRequired) {
      it(`requires a reason for "${status}"`, () => {
        const envelope = envelopeWith([checkExecution({ status })]);
        expect(paths(validateResultEnvelope(envelope))).toContain("/checks/0/reason");
      });
    }

    it("accepts a non-run status once it explains itself", () => {
      const envelope = envelopeWith(
        [checkExecution({ status: "skipped", reason: "quick profile skips tools" })],
        { status: "passed_with_warnings" },
      );
      expect(validateResultEnvelope(envelope)).toEqual([]);
    });

    it("rejects an exit code that contradicts the overall status", () => {
      const envelope = envelopeWith([], { status: "blocked", exitCode: 0 });
      expect(paths(validateResultEnvelope(envelope))).toContain("/run/exitCode");
    });

    it('rejects "passed" when a check did not run successfully', () => {
      const envelope = envelopeWith([
        checkExecution({ status: "unavailable", reason: "tool missing" }),
      ]);
      expect(paths(validateResultEnvelope(envelope))).toContain("/run/status");
    });

    it("rejects a summary that does not match the content", () => {
      const envelope = envelopeWith([checkExecution()]);
      envelope.summary = summarize([], []);
      expect(paths(validateResultEnvelope(envelope))).toContain("/summary/checks/total");
    });
  });
});
