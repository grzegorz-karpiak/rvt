import { describe, expect, it } from "vitest";
import { evaluatePolicy } from "../../src/core/policy/evaluate.js";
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
    severity: "medium",
    category: "package-metadata",
    title: "Manifest version is not valid semver",
    message: 'package.json: "version" expected a valid semver string.',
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

function failed(checkFindings: Finding[]): CheckExecution {
  return check({ status: "failed", findings: checkFindings });
}

function withStatus(status: CheckStatus): CheckExecution {
  return check({ status, reason: `${status} for test` });
}

describe("evaluatePolicy", () => {
  it("reports passed for an empty run", () => {
    const result = evaluatePolicy([], []);

    expect(result.status).toBe("passed");
    expect(result.exitCode).toBe(0);
    expect(result.summary.checks.total).toBe(0);
    expect(result.summary.findings.total).toBe(0);
  });

  it("reports passed when every check passed", () => {
    const result = evaluatePolicy([check(), check({ checkId: "builtin:RVT-PKG-002" })], []);

    expect(result.status).toBe("passed");
    expect(result.exitCode).toBe(0);
    expect(result.summary.checks.byStatus.passed).toBe(2);
  });

  it("does not treat not_applicable as a warning", () => {
    const result = evaluatePolicy([withStatus("not_applicable")], []);

    expect(result.status).toBe("passed");
    expect(result.exitCode).toBe(0);
  });

  it.each<CheckStatus>(["skipped", "unavailable", "error"])(
    "warns when an optional check is %s",
    (status) => {
      const result = evaluatePolicy([check(), withStatus(status)], []);

      expect(result.status).toBe("passed_with_warnings");
      expect(result.exitCode).toBe(0);
      expect(result.summary.checks.byStatus[status]).toBe(1);
    },
  );

  it("warns on a finding below the threshold", () => {
    const medium = finding({ severity: "medium" });
    const result = evaluatePolicy([failed([medium])], [medium]);

    expect(result.status).toBe("passed_with_warnings");
    expect(result.exitCode).toBe(0);
    expect(result.summary.findings.total).toBe(1);
    expect(result.summary.findings.blocking).toBe(0);
    expect(result.summary.findings.bySeverity.medium).toBe(1);
  });

  it("blocks a finding at the threshold", () => {
    const high = finding({ severity: "high" });
    const result = evaluatePolicy([failed([high])], [high], "high");

    expect(result.status).toBe("blocked");
    expect(result.exitCode).toBe(1);
    expect(result.summary.findings.blocking).toBe(1);
  });

  it("blocks a finding above the threshold", () => {
    const critical = finding({ severity: "critical" });
    const result = evaluatePolicy([failed([critical])], [critical], "info");

    expect(result.status).toBe("blocked");
    expect(result.exitCode).toBe(1);
  });

  it("changes only the blocking decision when failOn is raised", () => {
    const medium = finding({ severity: "medium" });

    expect(evaluatePolicy([failed([medium])], [medium], "medium")).toMatchObject({
      status: "blocked",
      exitCode: 1,
    });
    expect(evaluatePolicy([failed([medium])], [medium], "critical")).toMatchObject({
      status: "passed_with_warnings",
      exitCode: 0,
    });
  });

  it("counts only findings at or above failOn as blocking", () => {
    const findings = [
      finding({ severity: "low", title: "low" }),
      finding({ severity: "high", title: "high" }),
      finding({ severity: "critical", title: "critical" }),
    ];
    const result = evaluatePolicy([failed(findings)], findings, "high");

    expect(result.summary.findings.total).toBe(3);
    expect(result.summary.findings.blocking).toBe(2);
    expect(result.summary.findings.bySeverity).toEqual({
      info: 0,
      low: 1,
      medium: 0,
      high: 1,
      critical: 1,
    });
  });

  it("blocks when findings are present and one is blocking", () => {
    const findings = [
      finding({ severity: "info", title: "info" }),
      finding({ severity: "critical", title: "critical" }),
    ];
    const result = evaluatePolicy([failed(findings)], findings);

    expect(result.status).toBe("blocked");
    expect(result.exitCode).toBe(1);
  });

  it("keeps the summary independent of severity ordering", () => {
    const severities: Severity[] = ["info", "low", "medium", "high", "critical"];
    const findings = severities.map((severity) => finding({ severity, title: severity }));
    const result = evaluatePolicy([failed(findings)], findings, "critical");

    expect(result.summary.findings.blocking).toBe(1);
    expect(result.summary.findings.bySeverity).toEqual({
      info: 1,
      low: 1,
      medium: 1,
      high: 1,
      critical: 1,
    });
  });
});
