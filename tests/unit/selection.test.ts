import { describe, expect, it } from "vitest";
import type {
  EffectiveConfig,
  EffectiveCustomCheck,
  EffectiveCustomTool,
  EffectiveToolConfig,
} from "../../src/core/config/defaults.js";
import type { AdapterDefinition } from "../../src/core/registry/adapters.js";
import type { RuleDefinition } from "../../src/core/registry/types.js";
import { assembleReport } from "../../src/core/report/assemble.js";
import { PROFILE_NAMES, validateResultEnvelope } from "../../src/core/result/envelope.js";
import {
  PROFILE_CAPABILITIES,
  selectCustomChecks,
  selectCustomTools,
  selectRules,
  selectTools,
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
  it("models profiles: quick is built-ins only, ci adds tools, release adds release checks", () => {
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

  it("accepts a tool:<id> from toolCheckIds and selects no built-in rule", () => {
    const selection = selectRules({
      rules: RULES,
      profile: "ci",
      only: ["tool:knip"],
      toolCheckIds: ["tool:knip"],
    });

    expect(selection.selected).toEqual([]);
    expect(selection.skipped.map((entry) => entry.reason)).toEqual([
      "not selected by --rule",
      "not selected by --rule",
      "not selected by --rule",
    ]);
  });

  it("keeps built-in rules running under --safe-mode: they are inspect-only", () => {
    const selection = selectRules({ rules: RULES, profile: "quick", safeMode: true });

    expect(ids(selection.selected)).toEqual(ids(RULES));
    expect(selection.skipped).toEqual([]);
  });
});

function adapter(): AdapterDefinition {
  return {
    id: "knip",
    displayName: "Knip",
    checkId: "tool:knip",
    toolId: "knip",
    applicability: () => true,
    buildInvocation: () => ({
      command: "knip",
      args: [],
      cwd: "/repo",
      timeoutMs: 1,
      maxStdoutBytes: 1,
      maxStderrBytes: 1,
    }),
    parse: () => ({ ok: true, findings: [] }),
    defaultTimeoutMs: 300_000,
    docs: "docs/tools/knip.md",
  };
}

function toolConfig(overrides: Partial<EffectiveToolConfig> = {}): EffectiveConfig["tools"] {
  return {
    knip: {
      enabled: "auto",
      path: null,
      profiles: ["ci", "release"],
      timeoutMs: 300_000,
      ...overrides,
    },
    trivy: {
      enabled: "auto",
      path: null,
      profiles: ["ci", "release"],
      timeoutMs: 600_000,
    },
    actionlint: {
      enabled: "auto",
      path: null,
      profiles: ["ci", "release"],
      timeoutMs: 300_000,
    },
    zizmor: {
      enabled: "auto",
      path: null,
      profiles: ["ci", "release"],
      timeoutMs: 300_000,
      online: false,
    },
  };
}

describe("selectTools", () => {
  const ADAPTERS = [adapter()];

  it("excludes tools from the quick profile, like the profile capability says", () => {
    const selection = selectTools({ adapters: ADAPTERS, profile: "quick", tools: toolConfig() });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools).toHaveLength(1);
    expect(selection.skippedTools[0]?.reason).toContain('"quick"');
  });

  it.each(["ci", "release"] as const)("selects Knip in the %s profile", (profile) => {
    const selection = selectTools({ adapters: ADAPTERS, profile, tools: toolConfig() });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["knip"]);
    expect(selection.skippedTools).toEqual([]);
  });

  it("skips a disabled tool with a reason even when the profile includes it", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig({ enabled: "disabled" }),
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toBe("disabled by configuration");
  });

  it("honours tools.knip.profiles as a second profile filter", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig({ profiles: ["release"] }),
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toContain("tools.knip.profiles");
  });

  it("never drops an adapter: selected plus skipped is the whole registry", () => {
    const selection = selectTools({ adapters: ADAPTERS, profile: "quick", tools: toolConfig() });

    expect(selection.tools.length + selection.skippedTools.length).toBe(ADAPTERS.length);
  });

  it("narrows tools to a named tool:<id>", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig(),
      only: ["tool:knip"],
    });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["knip"]);
    expect(selection.skippedTools).toEqual([]);
  });

  it("skips every tool when --rule names a different tool", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig(),
      only: ["tool:trivy"],
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toBe("not selected by --rule");
  });

  it("keeps tools profile-driven when --rule names no tool id", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig(),
      only: ["RVT-PKG-001"],
    });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["knip"]);
  });

  it("lets an explicit tool:<id> win over tools.<id>.enabled = disabled", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig({ enabled: "disabled" }),
      only: ["tool:knip"],
    });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["knip"]);
  });

  it("still applies the profile before --rule", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "quick",
      tools: toolConfig(),
      only: ["tool:knip"],
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toContain('"quick"');
  });

  it("skips every tool under --safe-mode, even one named by --rule", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "ci",
      tools: toolConfig(),
      only: ["tool:knip"],
      safeMode: true,
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toBe("skipped by --safe-mode");
  });

  it("reports --safe-mode before the profile: a quick run still says why the tool was skipped", () => {
    const selection = selectTools({
      adapters: ADAPTERS,
      profile: "quick",
      tools: toolConfig(),
      safeMode: true,
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedTools[0]?.reason).toBe("skipped by --safe-mode");
  });
});

function customCheck(overrides: Partial<EffectiveCustomCheck> = {}): EffectiveCustomCheck {
  return {
    id: "lint",
    checkId: "custom:lint",
    enabled: true,
    profiles: ["ci", "release"],
    command: { command: "node", args: ["lint.mjs"] },
    packageScript: null,
    cwd: ".",
    env: { mode: "inherit", allow: [], set: {} },
    timeoutMs: 1_000,
    output: "exit-code",
    severity: "high",
    ...overrides,
  };
}

describe("selectCustomChecks", () => {
  it("skips every custom check under --safe-mode, even one named by --rule", () => {
    const selection = selectCustomChecks({
      checks: [
        customCheck(),
        customCheck({
          id: "script",
          checkId: "custom:script",
          command: null,
          packageScript: "verify",
        }),
      ],
      profile: "ci",
      only: ["custom:lint"],
      safeMode: true,
    });

    expect(selection.checks).toEqual([]);
    expect(selection.skippedCustom.map((entry) => entry.reason)).toEqual([
      "skipped by --safe-mode",
      "skipped by --safe-mode",
    ]);
  });

  it("keeps --no-custom as its own reason before safe mode", () => {
    const selection = selectCustomChecks({
      checks: [customCheck()],
      profile: "ci",
      noCustom: true,
      safeMode: true,
    });

    expect(selection.skippedCustom[0]?.reason).toBe("disabled by --no-custom");
  });

  it("reports --safe-mode before the profile for custom checks", () => {
    const selection = selectCustomChecks({
      checks: [customCheck()],
      profile: "quick",
      safeMode: true,
    });

    expect(selection.checks).toEqual([]);
    expect(selection.skippedCustom[0]?.reason).toBe("skipped by --safe-mode");
  });
});

function customTool(overrides: Partial<EffectiveCustomTool> = {}): EffectiveCustomTool {
  return {
    id: "scanner",
    checkId: "tool:scanner",
    enabled: true,
    profiles: ["ci", "release"],
    command: { command: "scanner", args: [] },
    cwd: ".",
    env: { mode: "inherit", allow: [], set: {} },
    timeoutMs: 1_000,
    output: "rvt-json",
    severity: "medium",
    ...overrides,
  };
}

describe("selectCustomTools", () => {
  it("narrows custom tools to a named tool:<id>", () => {
    const selection = selectCustomTools({
      tools: [customTool(), customTool({ id: "other", checkId: "tool:other" })],
      profile: "ci",
      only: ["tool:scanner"],
    });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["scanner"]);
    expect(selection.skippedCustomTools[0]?.reason).toBe("not selected by --rule");
  });

  it("keeps --no-custom as the kill switch over --rule", () => {
    const selection = selectCustomTools({
      tools: [customTool()],
      profile: "ci",
      noCustom: true,
      only: ["tool:scanner"],
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedCustomTools[0]?.reason).toBe("disabled by --no-custom");
  });

  it("keeps custom tools profile-driven when --rule names no tool id", () => {
    const selection = selectCustomTools({
      tools: [customTool()],
      profile: "ci",
      only: ["RVT-PKG-001"],
    });

    expect(selection.tools.map((entry) => entry.id)).toEqual(["scanner"]);
  });

  it("skips every custom tool under --safe-mode, even one named by --rule", () => {
    const selection = selectCustomTools({
      tools: [customTool()],
      profile: "ci",
      only: ["tool:scanner"],
      safeMode: true,
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedCustomTools[0]?.reason).toBe("skipped by --safe-mode");
  });

  it("reports --safe-mode before the profile for custom tools", () => {
    const selection = selectCustomTools({
      tools: [customTool()],
      profile: "quick",
      safeMode: true,
    });

    expect(selection.tools).toEqual([]);
    expect(selection.skippedCustomTools[0]?.reason).toBe("skipped by --safe-mode");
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
