import { describe, expect, it } from "vitest";
import { sortChecks, sortFindings } from "../../src/core/result/sort.js";
import type { CheckExecution, Finding } from "../../src/core/result/types.js";

function check(checkId: string, status: CheckExecution["status"] = "passed"): CheckExecution {
  return {
    checkId,
    kind: "builtin",
    status,
    scope: { type: "repository" },
    findings: [],
    durationMs: 0,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "RVT-PKG-001",
    source: { type: "builtin", id: "rvt-core" },
    severity: "medium",
    category: "package-metadata",
    title: "title",
    message: "message",
    evidence: {},
    ...overrides,
  };
}

function ids(checks: CheckExecution[]): string[] {
  return checks.map((entry) => entry.checkId);
}

describe("sortChecks", () => {
  it("orders checks by the supplied registry order", () => {
    const input = [check("C"), check("A"), check("B")];

    expect(ids(sortChecks(input, ["A", "B", "C"]))).toEqual(["A", "B", "C"]);
  });

  it("puts unknown checks after known ones, alphabetically", () => {
    const input = [check("Z"), check("B"), check("A")];

    expect(ids(sortChecks(input, ["A"]))).toEqual(["A", "B", "Z"]);
  });

  it("keeps duplicate ids in input order", () => {
    const first = check("A");
    const second = check("A", "failed");

    expect(sortChecks([first, second], ["A"])).toEqual([first, second]);
  });

  it("does not mutate the input array", () => {
    const input = [check("B"), check("A")];
    const snapshot = [...input];

    sortChecks(input, ["A", "B"]);

    expect(input).toEqual(snapshot);
  });

  it("is deterministic", () => {
    const input = [check("C"), check("B"), check("A")];

    expect(JSON.stringify(sortChecks(input, ["A", "B"]))).toBe(
      JSON.stringify(sortChecks(input, ["A", "B"])),
    );
  });
});

describe("sortFindings", () => {
  it("orders findings by severity, highest first", () => {
    const findings = [
      finding({ severity: "info", title: "info" }),
      finding({ severity: "critical", title: "critical" }),
      finding({ severity: "medium", title: "medium" }),
      finding({ severity: "low", title: "low" }),
      finding({ severity: "high", title: "high" }),
    ];

    expect(sortFindings(findings).map((entry) => entry.title)).toEqual([
      "critical",
      "high",
      "medium",
      "low",
      "info",
    ]);
  });

  it("orders findings of equal severity by file, line, column and rule id", () => {
    const findings = [
      finding({ title: "b", location: { file: "b.ts" } }),
      finding({ title: "a-line-2", location: { file: "a.ts", line: 2 } }),
      finding({ title: "a-col-2", location: { file: "a.ts", line: 1, column: 2 } }),
      finding({ title: "a-col-1", location: { file: "a.ts", line: 1, column: 1 } }),
      finding({ title: "a-no-line", location: { file: "a.ts" } }),
      finding({ title: "a-rule-b", location: { file: "a.ts", line: 1 }, ruleId: "RVT-B-001" }),
      finding({ title: "a-rule-a", location: { file: "a.ts", line: 1 }, ruleId: "RVT-A-001" }),
    ];

    expect(sortFindings(findings).map((entry) => entry.title)).toEqual([
      "a-no-line",
      "a-rule-a",
      "a-rule-b",
      "a-col-1",
      "a-col-2",
      "a-line-2",
      "b",
    ]);
  });

  it("puts findings without a location last", () => {
    const findings = [
      finding({ title: "unlocated" }),
      finding({ title: "located", location: { file: "z.ts" } }),
    ];

    expect(sortFindings(findings).map((entry) => entry.title)).toEqual(["located", "unlocated"]);
  });

  it("keeps findings with equal keys in input order", () => {
    const first = finding({ title: "first" });
    const second = finding({ title: "second" });

    expect(sortFindings([first, second]).map((entry) => entry.title)).toEqual(["first", "second"]);
  });

  it("does not mutate the input array or the findings", () => {
    const input = [
      finding({ title: "low", severity: "low" }),
      finding({ title: "high", severity: "high" }),
    ];
    const snapshot = structuredClone(input);

    sortFindings(input);

    expect(input).toEqual(snapshot);
  });

  it("is deterministic", () => {
    const input = [
      finding({ title: "b", location: { file: "b.ts" } }),
      finding({ title: "a", location: { file: "a.ts" } }),
    ];

    expect(JSON.stringify(sortFindings(input))).toBe(JSON.stringify(sortFindings(input)));
  });
});
