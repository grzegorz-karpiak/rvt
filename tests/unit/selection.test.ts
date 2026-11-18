import { describe, expect, it } from "vitest";
import type { RuleDefinition } from "../../src/core/registry/types.js";
import { assembleReport } from "../../src/core/report/assemble.js";
import { PROFILE_NAMES, validateResultEnvelope } from "../../src/core/result/envelope.js";
import {
  PROFILE_CAPABILITIES,
  selectRules,
  UnknownRuleError,
} from "../../src/core/scheduler/select.js";
import type { StackModel } from "../../src/core/stack/model.js";

function rule(id: string): RuleDefinition {
  return {
    id,
    title: `Rule ${id}`,
    category: "package-metadata",
    defaultSeverity: "medium",
    description: "Test rule description.",
    rationale: "Test rule rationale.",
    detection: "Test rule detection.",
    limitations: "Test rule limitations.",
    applicability: {},
    documentationPath: `docs/rules/${id}.md`,
    since: "0.1.0",
    status: "active",
    run: async () => ({ findings: [] }),
  };
}

const RULES: readonly RuleDefinition[] = [
  rule("RVT-PKG-001"),
  rule("RVT-PKG-002"),
  rule("RVT-WS-001"),
];

function ids(rules: readonly RuleDefinition[]): string[] {
  return rules.map((entry) => entry.id);
}

describe("PROFILE_CAPABILITIES", () => {
  it("models D-104: quick is built-ins only, ci adds tools, release adds release checks", () => {
    expect(PROFILE_CAPABILITIES).toEqual({
      quick: { tools: false, custom: "none" },
      ci: { tools: true, custom: "ci" },
      release: { tools: true, custom: "release" },
    });
  });
});

describe("selectRules", () => {
  it.each(PROFILE_NAMES)("selects every built-in rule in the %s profile", (profile) => {
    const selection = selectRules({ rules: RULES, profile });

    expect(selection.profile).toBe(profile);
    expect(ids(selection.selected)).toEqual(ids(RULES));
    expect(selection.skipped).toEqual([]);
  });

  it("runs only --rule ids and reports the rest as skipped with a reason", () => {
    const selection = selectRules({ rules: RULES, profile: "quick", only: ["RVT-WS-001"] });

    expect(ids(selection.selected)).toEqual(["RVT-WS-001"]);
    expect(ids(selection.skipped.map((entry) => entry.rule))).toEqual([
      "RVT-PKG-001",
      "RVT-PKG-002",
    ]);
    for (const entry of selection.skipped) {
      expect(entry.reason.trim()).not.toBe("");
    }
  });

  it("never drops a rule: selected plus skipped is the whole registry", () => {
    const selection = selectRules({ rules: RULES, profile: "quick", only: ["RVT-PKG-002"] });

    expect(selection.selected.length + selection.skipped.length).toBe(RULES.length);
  });

  it("keeps registry order in both lists", () => {
    const selection = selectRules({ rules: RULES, profile: "quick", only: ["RVT-PKG-002"] });

    expect(ids(selection.selected)).toEqual(["RVT-PKG-002"]);
    expect(ids(selection.skipped.map((entry) => entry.rule))).toEqual([
      "RVT-PKG-001",
      "RVT-WS-001",
    ]);
  });

  it("treats an empty --rule list as no filter", () => {
    const selection = selectRules({ rules: RULES, profile: "quick", only: [] });

    expect(selection.skipped).toEqual([]);
  });

  it("ignores duplicate --rule ids", () => {
    const selection = selectRules({
      rules: RULES,
      profile: "quick",
      only: ["RVT-PKG-001", "RVT-PKG-001"],
    });

    expect(ids(selection.selected)).toEqual(["RVT-PKG-001"]);
  });

  it("rejects an unknown --rule id and lists the known ones", () => {
    let caught: unknown;
    try {
      selectRules({ rules: RULES, profile: "quick", only: ["RVT-NOPE-999"] });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnknownRuleError);
    const unknown = caught as UnknownRuleError;
    expect(unknown.ruleId).toBe("RVT-NOPE-999");
    expect(unknown.known).toEqual(ids(RULES));
  });
});

describe("assembleReport with a selection", () => {
  const stack: StackModel = {
    root: "/repo",
    packageManagers: [],
    workspaces: [{ id: ".", path: ".", kind: "root" }],
    applications: [],
    infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
    ambiguity: [],
  };

  it("records excluded rules as skipped and keeps the effective profile", () => {
    const selected = RULES[0];
    if (selected === undefined) {
      throw new Error("RULES must not be empty");
    }
    const selection = selectRules({ rules: RULES, profile: "ci", only: [selected.id] });

    const envelope = assembleReport({
      rvtVersion: "0.1.0-test",
      root: "/repo",
      stack,
      runs: [{ rule: selected, outcome: { findings: [] }, durationMs: 1 }],
      skipped: selection.skipped,
      profile: selection.profile,
      startedAt: "2026-12-16T09:00:00.000Z",
      durationMs: 3,
    });

    expect(envelope.run.profile).toBe("ci");
    expect(envelope.checks.map((check) => [check.checkId, check.status])).toEqual([
      ["builtin:RVT-PKG-001", "passed"],
      ["builtin:RVT-PKG-002", "skipped"],
      ["builtin:RVT-WS-001", "skipped"],
    ]);
    expect(envelope.summary.checks.byStatus.skipped).toBe(2);
    // A filtered run verifies less than everything, so it never claims a full pass.
    expect(envelope.run.status).toBe("passed_with_warnings");
    expect(envelope.run.exitCode).toBe(0);
  });

  it("records the effective fail-on threshold so the report validates itself", () => {
    const selected = RULES[0];
    if (selected === undefined) {
      throw new Error("RULES must not be empty");
    }

    const envelope = assembleReport({
      rvtVersion: "0.1.0-test",
      root: "/repo",
      stack,
      runs: [{ rule: selected, outcome: { findings: [] }, durationMs: 1 }],
      failOn: "medium",
      startedAt: "2026-12-16T09:00:00.000Z",
      durationMs: 3,
    });

    expect(envelope.run.failOn).toBe("medium");
    expect(validateResultEnvelope(envelope)).toEqual([]);
  });
});
