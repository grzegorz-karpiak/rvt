import { describe, expect, it } from "vitest";
import { evaluatePolicy } from "../../src/core/policy/evaluate.js";
import {
  type ResultEnvelope,
  summarize,
  validateResultEnvelope,
} from "../../src/core/result/envelope.js";
import { deriveOverallStatus } from "../../src/core/result/status.js";
import type {
  CheckExecution,
  CheckStatus,
  Finding,
  Severity,
} from "../../src/core/result/types.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "RVT-PKG-001",
    source: { type: "builtin", id: "rvt-core" },
    severity: "high",
    category: "package-metadata",
    title: "Manifest is invalid",
    message: "package.json is not valid.",
    evidence: {},
    ...overrides,
  };
}

function check(overrides: Partial<CheckExecution> = {}): CheckExecution {
  return {
    checkId: "builtin:RVT-PKG-001",
    kind: "builtin",
    status: "passed",
    scope: { type: "repository" },
    findings: [],
    durationMs: 1,
    ...overrides,
  };
}

function withStatus(status: CheckStatus, checkId = "builtin:RVT-PKG-001"): CheckExecution {
  const execution = check({ checkId, status });
  if (status === "failed") {
    return { ...execution, findings: [finding()] };
  }
  if (status !== "passed") {
    return { ...execution, reason: `${status} for test` };
  }
  return execution;
}

const ALL_STATUSES: CheckStatus[] = [
  "passed",
  "failed",
  "skipped",
  "not_applicable",
  "unavailable",
  "error",
];

describe("deriveOverallStatus", () => {
  it("reports passed for an empty run", () => {
    expect(deriveOverallStatus({ checks: [], findings: [], failOn: "high" })).toBe("passed");
  });

  it("reports passed when every check passed", () => {
    const checks = [check(), check({ checkId: "builtin:RVT-PKG-002" })];
    expect(deriveOverallStatus({ checks, findings: [], failOn: "high" })).toBe("passed");
  });

  it("does not treat not_applicable as a warning", () => {
    const checks = [withStatus("not_applicable")];
    expect(deriveOverallStatus({ checks, findings: [], failOn: "high" })).toBe("passed");
  });

  it.each<CheckStatus>(["skipped", "unavailable", "error"])(
    "warns when an optional check is %s",
    (status) => {
      const result = evaluatePolicy([check(), withStatus(status)], []);

      expect(result.status).toBe("passed_with_warnings");
      expect(result.exitCode).toBe(0);
    },
  );

  it.each<CheckStatus>(["skipped", "unavailable", "error"])(
    "is incomplete when a required check is %s",
    (status) => {
      const required = withStatus(status, "tool:knip");
      const result = evaluatePolicy([check(), required], [], "high", {
        requiredChecks: ["tool:knip"],
      });

      expect(result.status).toBe("incomplete");
      expect(result.exitCode).toBe(2);
    },
  );

  it("is incomplete when a required check is absent from the run", () => {
    const result = evaluatePolicy([check()], [], "high", { requiredChecks: ["tool:knip"] });

    expect(result.status).toBe("incomplete");
    expect(result.exitCode).toBe(2);
  });

  it("stays passed when the required check passed", () => {
    const result = evaluatePolicy([check({ checkId: "tool:knip" })], [], "high", {
      requiredChecks: ["tool:knip"],
    });

    expect(result.status).toBe("passed");
    expect(result.exitCode).toBe(0);
  });

  it("warns on a finding below the threshold", () => {
    const medium = finding({ severity: "medium" });
    const result = evaluatePolicy([withStatus("failed")], [medium], "high");

    expect(result.status).toBe("passed_with_warnings");
    expect(result.exitCode).toBe(0);
  });

  it("blocks a finding at the threshold", () => {
    const high = finding({ severity: "high" });
    const result = evaluatePolicy([withStatus("failed")], [high], "high");

    expect(result.status).toBe("blocked");
    expect(result.exitCode).toBe(1);
  });

  it("changes only the blocking decision when failOn changes", () => {
    const medium = finding({ severity: "medium" });
    const checks = [withStatus("failed")];

    expect(evaluatePolicy(checks, [medium], "medium")).toMatchObject({
      status: "blocked",
      exitCode: 1,
    });
    expect(evaluatePolicy(checks, [medium], "critical")).toMatchObject({
      status: "passed_with_warnings",
      exitCode: 0,
    });
  });

  it("prefers incomplete over blocked", () => {
    const critical = finding({ severity: "critical" });
    const checks = [withStatus("unavailable", "tool:knip")];
    const result = evaluatePolicy(checks, [critical], "high", {
      requiredChecks: ["tool:knip"],
    });

    expect(result.status).toBe("incomplete");
    expect(result.exitCode).toBe(2);
  });

  it("reports error for a global error, even with blocking findings", () => {
    const critical = finding({ severity: "critical" });
    const result = evaluatePolicy([withStatus("failed")], [critical], "high", {
      globalError: true,
    });

    expect(result.status).toBe("error");
    expect(result.exitCode).toBe(2);
  });

  it("treats a failed check without findings as a warning, never as passed", () => {
    const result = deriveOverallStatus({
      checks: [check({ status: "failed" })],
      findings: [],
      failOn: "high" as Severity,
    });

    expect(result).toBe("passed_with_warnings");
  });

  it.each<CheckStatus>(["unavailable", "error"])(
    "never reports passed when a check is %s",
    (status) => {
      for (const other of ALL_STATUSES) {
        const checks = [withStatus(status, "tool:knip"), withStatus(other)];
        expect(
          deriveOverallStatus({ checks, findings: [], failOn: "high" }),
          `${status} combined with ${other}`,
        ).not.toBe("passed");
      }
    },
  );
});

const baseRun: ResultEnvelope["run"] = {
  profile: "quick",
  root: "/repo",
  startedAt: "2026-12-16T10:00:00.000Z",
  durationMs: 5,
  config: { path: null, source: "defaults", hash: null },
  exitCode: 0,
  status: "passed",
};

function envelopeWith(
  checks: CheckExecution[],
  run: Partial<ResultEnvelope["run"]> = {},
): ResultEnvelope {
  const findings = checks.flatMap((execution) => execution.findings);
  return {
    schemaVersion: "1.0",
    rvtVersion: "0.1.0",
    run: { ...baseRun, ...run },
    stack: {
      root: "/repo",
      packageManagers: [],
      workspaces: [],
      applications: [],
      infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
      ambiguity: [],
    },
    checks,
    findings,
    summary: summarize(checks, findings),
  };
}

function paths(envelope: ResultEnvelope): string[] {
  return validateResultEnvelope(envelope).map((violation) => violation.path);
}

describe("overall-status invariants", () => {
  it("accepts a passed envelope with clean checks", () => {
    expect(validateResultEnvelope(envelopeWith([check()]))).toEqual([]);
  });

  it('rejects "passed" when a check failed', () => {
    expect(paths(envelopeWith([withStatus("failed")]))).toContain("/run/status");
  });

  it('rejects "passed" when findings exist', () => {
    const medium = finding({ severity: "medium" });
    const envelope = envelopeWith([{ ...check(), findings: [medium] }]);
    expect(paths(envelope)).toContain("/run/status");
  });

  it('rejects "blocked" without a blocking finding', () => {
    expect(paths(envelopeWith([], { status: "blocked", exitCode: 1 }))).toContain("/run/status");
  });

  it('accepts "blocked" with a blocking finding', () => {
    const high = finding({ severity: "high" });
    const checks = [{ ...check(), status: "failed" as const, findings: [high] }];
    expect(paths(envelopeWith(checks, { status: "blocked", exitCode: 1 }))).toEqual([]);
  });

  it('rejects "blocked" when the only finding is below the effective threshold', () => {
    const medium = finding({ severity: "medium" });
    const checks = [{ ...check(), status: "failed" as const, findings: [medium] }];

    const atHigh = envelopeWith(checks, { status: "blocked", exitCode: 1 });
    expect(validateResultEnvelope(atHigh, { failOn: "high" }).map((v) => v.path)).toContain(
      "/run/status",
    );

    const atMedium = envelopeWith(checks, { status: "blocked", exitCode: 1 });
    atMedium.summary = summarize(checks, [medium], "medium");
    expect(validateResultEnvelope(atMedium, { failOn: "medium" })).toEqual([]);
  });

  it('accepts "incomplete"', () => {
    const envelope = envelopeWith([withStatus("unavailable")], {
      status: "incomplete",
      exitCode: 2,
    });
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });
});
