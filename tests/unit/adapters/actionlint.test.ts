import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../../src/core/config/defaults.js";
import { actionlintAdapter } from "../../../src/adapters/actionlint/index.js";
import {
  ACTIONLINT_STDERR_LIMIT_BYTES,
  ACTIONLINT_STDOUT_LIMIT_BYTES,
  buildActionlintInvocation,
} from "../../../src/adapters/actionlint/invoke.js";
import { parseActionlintOutput } from "../../../src/adapters/actionlint/parse.js";
import {
  type AdapterContext,
  getAdapter,
  getAdaptersForTool,
} from "../../../src/core/registry/adapters.js";
import { type Finding, FindingSchema } from "../../../src/core/result/types.js";
import type { StackModel } from "../../../src/core/stack/model.js";
import type { ProcessFailure, ProcessSuccess } from "../../../src/process/exec.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readFixture(name: string): string {
  return readFileSync(path.join(repoRoot, "fixtures/tools/actionlint", name), "utf8");
}

const baseStack: StackModel = {
  root: "/repo",
  packageManagers: [],
  workspaces: [],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

const workflowStack: StackModel = {
  ...baseStack,
  infrastructure: {
    ...baseStack.infrastructure,
    githubWorkflows: [".github/workflows/ci.yml"],
  },
};

const context: AdapterContext = {
  root: "/repo",
  stack: workflowStack,
  tool: { id: "actionlint", path: "/usr/local/bin/actionlint", version: "1.7.7" },
  timeoutMs: 45_000,
  config: defaultConfig(),
};

function success(overrides: Partial<ProcessSuccess> = {}): ProcessSuccess {
  return {
    ok: true,
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 1,
    ...overrides,
  };
}

const timeoutFailure: ProcessFailure = {
  ok: false,
  code: "RVT_PROCESS_TIMEOUT",
  message: "timed out after 1000 ms",
  stdout: "",
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
  exitCode: null,
  signal: null,
  durationMs: 1000,
};

function parseFixture(exitCode: 0 | 1 = 1) {
  return actionlintAdapter.parse({
    stdout: readFixture("errors.jsonl"),
    stderr: "",
    process: success({ exitCode }),
  });
}

function expectFindings(result: ReturnType<typeof parseFixture>): Finding[] {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.findings;
}

function expectParseError(result: ReturnType<typeof parseFixture>): {
  code: string;
  message: string;
} {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected a parse error");
  }
  return result;
}

/** Stable one-line projection of a finding; native ids, severities and positions stay visible. */
function summarize(findings: readonly Finding[]): string[] {
  return findings.map((finding) => {
    const position = `${finding.location?.file ?? "-"}:${finding.location?.line ?? 0}:${finding.location?.column ?? 0}`;
    return `${finding.source.nativeRuleId ?? "?"} ${finding.severity} ${position}`;
  });
}

describe("actionlint adapter definition", () => {
  it("declares its identity, defaults and docs", () => {
    expect(actionlintAdapter.id).toBe("actionlint");
    expect(actionlintAdapter.displayName).toBe("actionlint");
    expect(actionlintAdapter.checkId).toBe("tool:actionlint");
    expect(actionlintAdapter.toolId).toBe("actionlint");
    expect(actionlintAdapter.defaultTimeoutMs).toBe(300_000);
    expect(actionlintAdapter.docs).toBe("docs/tools/actionlint.md");
  });

  it("is applicable only when the stack has GitHub workflows", () => {
    expect(actionlintAdapter.applicability(workflowStack)).toBe(true);
    expect(actionlintAdapter.applicability(baseStack)).toBe(false);
  });

  it("builds a shell-free invocation from the context", () => {
    expect(buildActionlintInvocation(context)).toStrictEqual({
      command: "/usr/local/bin/actionlint",
      args: ["-format", "{{json .}}", "-no-color", "-shellcheck=", "-pyflakes="],
      cwd: "/repo",
      timeoutMs: 45_000,
      maxStdoutBytes: ACTIONLINT_STDOUT_LIMIT_BYTES,
      maxStderrBytes: ACTIONLINT_STDERR_LIMIT_BYTES,
    });
  });

  it("is registered for its tool in report order", () => {
    expect(getAdapter("actionlint")).toBe(actionlintAdapter);
    expect(getAdaptersForTool("actionlint")).toEqual([actionlintAdapter]);
    expect(getAdapter("nope")).toBeUndefined();
  });
});

describe("parseActionlintOutput", () => {
  it("parses every JSONL record of the recorded fixture", () => {
    const parsed = parseActionlintOutput(readFixture("errors.jsonl"));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(
      parsed.issues.map((issue) => [issue.kind, issue.file, issue.line, issue.column]),
    ).toEqual([
      ["syntax-check", ".github/workflows/broken.yml", 7, 5],
      ["expression", ".github/workflows/ci.yml", 14, 24],
      ["shellcheck", ".github/workflows/ci.yml", 20, 9],
    ]);
    expect(parsed.issues[0]?.message).toBe("mapping value is not allowed in this context");
  });

  it("treats an empty stream as a clean run", () => {
    expect(parseActionlintOutput("")).toEqual({ ok: true, issues: [] });
    expect(parseActionlintOutput("  \n")).toEqual({ ok: true, issues: [] });
  });

  it("rejects a malformed line with its position", () => {
    const parsed = parseActionlintOutput(readFixture("malformed.jsonl"));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      throw new Error("expected a parse error");
    }
    expect(parsed.code).toBe("RVT_PARSE_ERROR");
    expect(parsed.message).toContain("line 2");
  });

  it("rejects records without a message or filepath", () => {
    expect(parseActionlintOutput('{"filepath":"a.yml"}').ok).toBe(false);
    expect(parseActionlintOutput('{"message":"m"}').ok).toBe(false);
    expect(parseActionlintOutput("[1,2]").ok).toBe(false);
  });

  it("drops positions actionlint could not have reported", () => {
    const parsed = parseActionlintOutput(
      '{"message":"m","filepath":"a.yml","line":0,"column":-2,"kind":"expression"}',
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.issues).toEqual([{ message: "m", file: "a.yml", kind: "expression" }]);
  });
});

describe("actionlintAdapter.parse", () => {
  it("maps findings with native ids, severities and 1-based locations", () => {
    expect(summarize(expectFindings(parseFixture()))).toEqual([
      "actionlint:syntax-check high .github/workflows/broken.yml:7:5",
      "actionlint:expression high .github/workflows/ci.yml:14:24",
      "actionlint:shellcheck medium .github/workflows/ci.yml:20:9",
    ]);
  });

  it("keeps every finding valid against the result contract", () => {
    for (const finding of expectFindings(parseFixture())) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });

  it("never guesses upward for an unknown kind", () => {
    const result = actionlintAdapter.parse({
      stdout: '{"message":"m","filepath":"a.yml","line":3,"column":1,"kind":"weird"}',
      stderr: "",
      process: success({ exitCode: 1 }),
    });

    const finding = expectFindings(result)[0];
    expect(finding?.severity).toBe("medium");
    expect(finding?.title).toBe("Workflow issue");
    expect(finding?.source.nativeRuleId).toBe("actionlint:weird");
  });

  it("accepts a clean exit with no output", () => {
    const result = actionlintAdapter.parse({
      stdout: "",
      stderr: "",
      process: success(),
    });

    expect(result).toEqual({ ok: true, findings: [] });
  });

  it("rejects exit 1 without output instead of passing silently", () => {
    const result = actionlintAdapter.parse({
      stdout: "",
      stderr: "",
      process: success({ exitCode: 1 }),
    });

    expect(expectParseError(result).message).toContain("produced no JSON output");
  });

  it("rejects an operational exit code with the stderr excerpt", () => {
    const result = actionlintAdapter.parse({
      stdout: "",
      stderr: "could not read workflow: permission denied\n",
      process: success({ exitCode: 2 }),
    });

    const error = expectParseError(result);
    expect(error.code).toBe("RVT_PARSE_ERROR");
    expect(error.message).toContain("exited with code 2");
    expect(error.message).toContain("permission denied");
  });

  it("reports a process failure as a typed error", () => {
    const result = actionlintAdapter.parse({
      stdout: "",
      stderr: "",
      process: timeoutFailure,
    });

    const error = expectParseError(result);
    expect(error.code).toBe("RVT_PARSE_ERROR");
    expect(error.message).toContain("RVT_PROCESS_TIMEOUT");
  });
});
