import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/core/config/defaults.js";
import {
  type AdapterContext,
  type AdapterDefinition,
  BUILTIN_ADAPTERS,
  getAdapter,
  getAdaptersForTool,
  listAdapters,
} from "../../src/core/registry/adapters.js";
import {
  boundedText,
  mapSeverity,
  normalizeEvidence,
  normalizeFinding,
  normalizeLocation,
  toOneBased,
  toolSource,
} from "../../src/core/result/normalize.js";
import type { StackModel } from "../../src/core/stack/model.js";
import type { ProcessResult } from "../../src/process/exec.js";

const stack: StackModel = {
  root: "/repo",
  packageManagers: [],
  workspaces: [],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

const monorepoStack: StackModel = {
  ...stack,
  workspaces: [{ id: "apps/web", path: "apps/web", kind: "workspace" }],
};

const context: AdapterContext = {
  root: "/repo",
  stack,
  tool: { id: "knip", path: "/usr/local/bin/knip", version: "6.2.0" },
  timeoutMs: 30_000,
  config: defaultConfig(),
};

const processResult: ProcessResult = {
  ok: true,
  exitCode: 1,
  signal: null,
  stdout: '{"unlisted":["src/a.ts"]}',
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
  durationMs: 42,
};

const fakeAdapter: AdapterDefinition = {
  id: "fake",
  displayName: "Fake",
  checkId: "tool:fake",
  toolId: "knip",
  applicability: (candidate) => candidate.workspaces.length === 0,
  buildInvocation: (adapterContext) => ({
    command: adapterContext.tool.path,
    args: ["--reporter", "json", adapterContext.root],
    cwd: adapterContext.root,
    timeoutMs: adapterContext.timeoutMs,
    maxStdoutBytes: 1024,
    maxStderrBytes: 1024,
  }),
  parse: ({ stdout, process: result }) => {
    if (!result.ok || stdout === "") {
      return { ok: false, code: "RVT_PARSE_ERROR", message: "no output", hint: "run the tool" };
    }
    return { ok: true, findings: [], note: `exit ${result.exitCode}` };
  },
  defaultTimeoutMs: 30_000,
  docs: "docs/tools/fake.md",
};

describe("adapter contract", () => {
  it("builds a shell-free invocation from the context", () => {
    expect(fakeAdapter.buildInvocation(context)).toStrictEqual({
      command: "/usr/local/bin/knip",
      args: ["--reporter", "json", "/repo"],
      cwd: "/repo",
      timeoutMs: 30_000,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
  });

  it("decides applicability from the detected stack", () => {
    expect(fakeAdapter.applicability(stack)).toBe(true);
    expect(fakeAdapter.applicability(monorepoStack)).toBe(false);
  });

  it("narrows a successful parse", () => {
    const result = fakeAdapter.parse({ stdout: "{}", stderr: "", process: processResult });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected a successful parse");
    }
    expect(result.findings).toStrictEqual([]);
    expect(result.note).toBe("exit 1");
  });

  it("returns a typed parse error instead of throwing", () => {
    const result = fakeAdapter.parse({ stdout: "", stderr: "boom", process: processResult });
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("expected a failed parse");
    }
    expect(result).toStrictEqual({
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: "no output",
      hint: "run the tool",
    });
  });
});

describe("adapter registry", () => {
  it("lists the builtin adapters in order", () => {
    expect(listAdapters()).toBe(BUILTIN_ADAPTERS);
  });

  it("returns undefined for an unknown adapter id", () => {
    expect(getAdapter("does-not-exist")).toBeUndefined();
  });

  it("filters adapters by tool id", () => {
    const expected = BUILTIN_ADAPTERS.filter((adapter) => adapter.toolId === "knip");
    expect(getAdaptersForTool("knip")).toStrictEqual(expected);
  });
});

describe("toOneBased", () => {
  it("converts 0-based rows to 1-based lines", () => {
    expect(toOneBased(0)).toBe(1);
    expect(toOneBased(9)).toBe(10);
  });

  it("drops values that cannot be a row", () => {
    expect(toOneBased(-1)).toBeUndefined();
    expect(toOneBased(1.5)).toBeUndefined();
    expect(toOneBased(Number.NaN)).toBeUndefined();
    expect(toOneBased(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe("normalizeLocation", () => {
  it("keeps a POSIX path and 1-based positive positions", () => {
    expect(normalizeLocation({ file: " src\\index.ts ", line: 3, column: 7 })).toStrictEqual({
      file: "src/index.ts",
      line: 3,
      column: 7,
    });
  });

  it("drops invalid positions instead of clamping them", () => {
    expect(normalizeLocation({ file: "./a.ts", line: 0, column: -1, endLine: 1.5 })).toStrictEqual({
      file: "a.ts",
    });
  });

  it("keeps end positions when they are valid", () => {
    expect(normalizeLocation({ file: "a.ts", line: 1, endLine: 4, endColumn: 2 })).toStrictEqual({
      file: "a.ts",
      line: 1,
      endLine: 4,
      endColumn: 2,
    });
  });

  it("returns undefined for an empty file", () => {
    expect(normalizeLocation({ file: "   " })).toBeUndefined();
  });
});

describe("toolSource", () => {
  it("omits optional metadata it does not have", () => {
    expect(toolSource({ id: "knip" })).toStrictEqual({ type: "tool", id: "knip" });
  });

  it("preserves the tool version and native rule id", () => {
    expect(
      toolSource({ id: "knip", version: "6.2.0", nativeRuleId: "knip:unlisted" }),
    ).toStrictEqual({
      type: "tool",
      id: "knip",
      version: "6.2.0",
      nativeRuleId: "knip:unlisted",
    });
  });
});

describe("mapSeverity", () => {
  const table = { unlisted: "high", files: "medium" } as const;

  it("maps an exact name", () => {
    expect(mapSeverity("unlisted", table)).toBe("high");
  });

  it("trims and matches case-insensitively", () => {
    expect(mapSeverity(" FILES ", table)).toBe("medium");
  });

  it("falls back for an unknown name", () => {
    expect(mapSeverity("unknown", table)).toBe("info");
    expect(mapSeverity("unknown", table, "low")).toBe("low");
  });
});

describe("boundedText", () => {
  it("collapses whitespace", () => {
    expect(boundedText("  short\n text ")).toBe("short text");
  });

  it("truncates with an ellipsis", () => {
    expect(boundedText("abcdefghij", 8)).toBe("abcde...");
  });

  it("never splits a multibyte character", () => {
    expect(boundedText("😀😀😀😀😀😀", 5)).toBe("😀😀...");
    expect(boundedText("😀😀😀😀", 3)).toBe("😀😀😀");
  });
});

describe("normalizeEvidence", () => {
  it("sorts keys, bounds values and drops empty keys and undefined values", () => {
    const evidence = normalizeEvidence(
      {
        zeta: null,
        alpha: "x".repeat(50),
        middle: 42,
        flag: true,
        object: { a: 1 },
        "": "dropped",
        skipped: undefined,
      },
      { maxEntries: 4, maxLength: 10 },
    );
    expect(Object.keys(evidence)).toStrictEqual(["alpha", "flag", "middle", "object"]);
    expect(evidence.alpha).toBe("xxxxxxx...");
    expect(evidence.flag).toBe(true);
    expect(evidence.middle).toBe(42);
    expect(evidence.object).toBe('{"a":1}');
  });

  it("keeps null and stringifies non-finite numbers", () => {
    expect(normalizeEvidence({ value: null }).value).toBeNull();
    expect(normalizeEvidence({ value: Number.POSITIVE_INFINITY }).value).toBe("Infinity");
  });
});

describe("normalizeFinding", () => {
  it("assembles a contract-v1 finding with bounded evidence", () => {
    const finding = normalizeFinding({
      ruleId: "tool:knip",
      source: toolSource({ id: "knip", version: "6.2.0", nativeRuleId: "knip:unlisted" }),
      severity: "high",
      category: "unused-dependency",
      title: "Unlisted dependency",
      message: "src/a.ts imports lodash but package.json does not declare it.",
      location: { file: "src\\a.ts", line: 4, column: 1 },
      evidence: { issueType: "unlisted", file: "src/a.ts", raw: "x".repeat(500) },
      recommendation: "Declare lodash in package.json.",
    });
    expect(finding.ruleId).toBe("tool:knip");
    expect(finding.source).toStrictEqual({
      type: "tool",
      id: "knip",
      version: "6.2.0",
      nativeRuleId: "knip:unlisted",
    });
    expect(finding.location).toStrictEqual({ file: "src/a.ts", line: 4, column: 1 });
    expect(finding.evidence.issueType).toBe("unlisted");
    expect(String(finding.evidence.raw)).toHaveLength(200);
    expect(String(finding.evidence.raw).endsWith("...")).toBe(true);
    expect(finding.recommendation).toBe("Declare lodash in package.json.");
  });

  it("omits optional fields that are absent or meaningless", () => {
    const finding = normalizeFinding({
      ruleId: "tool:fake",
      source: toolSource({ id: "fake" }),
      severity: "info",
      category: "other",
      title: "T",
      message: "M",
      location: { file: "" },
    });
    expect(finding).toStrictEqual({
      ruleId: "tool:fake",
      source: { type: "tool", id: "fake" },
      severity: "info",
      category: "other",
      title: "T",
      message: "M",
      evidence: {},
    });
  });
});
