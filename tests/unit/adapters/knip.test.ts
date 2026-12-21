import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../../src/core/config/defaults.js";
import {
  KNIP_STDERR_LIMIT_BYTES,
  KNIP_STDOUT_LIMIT_BYTES,
  knipAdapter,
} from "../../../src/adapters/knip/index.js";
import {
  type AdapterContext,
  getAdapter,
  getAdaptersForTool,
} from "../../../src/core/registry/adapters.js";
import type { Finding } from "../../../src/core/result/types.js";
import type { StackModel } from "../../../src/core/stack/model.js";
import { type ProcessFailure, type ProcessSuccess, runProcess } from "../../../src/process/exec.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readFixture(name: string): string {
  return readFileSync(path.join(repoRoot, "fixtures/tools/knip", name), "utf8");
}

const baseStack: StackModel = {
  root: "/repo",
  packageManagers: [],
  workspaces: [],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

const typescriptStack: StackModel = {
  ...baseStack,
  languages: [{ name: "typescript", evidence: [] }],
};

const context: AdapterContext = {
  root: "/repo",
  stack: typescriptStack,
  tool: { id: "knip", path: "/usr/local/bin/knip", version: "6.56.2" },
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

function parseReport(name: string, exitCode: 0 | 1 = 1) {
  return knipAdapter.parse({
    stdout: readFixture(name),
    stderr: "",
    process: success({ exitCode }),
  });
}

function expectFindings(result: ReturnType<typeof parseReport>): Finding[] {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.findings;
}

function expectParseError(result: ReturnType<typeof parseReport>): {
  code: string;
  message: string;
} {
  expect(result.ok).toBe(false);
  if (result.ok) {
    throw new Error("expected a parse error");
  }
  return result;
}

/** Stable one-line projection of a finding; native ids and positions stay visible. */
function summarize(findings: readonly Finding[]): string[] {
  return findings.map((finding) => {
    const position = `${finding.location?.file ?? "-"}:${finding.location?.line ?? 0}:${finding.location?.column ?? 0}`;
    return `${finding.source.nativeRuleId ?? "?"} ${finding.severity} ${position} ${finding.evidence.name ?? ""}`.trim();
  });
}

describe("knip adapter definition", () => {
  it("declares its identity, defaults and docs", () => {
    expect(knipAdapter.id).toBe("knip");
    expect(knipAdapter.checkId).toBe("tool:knip");
    expect(knipAdapter.toolId).toBe("knip");
    expect(knipAdapter.defaultTimeoutMs).toBe(300_000);
    expect(knipAdapter.docs).toBe("docs/tools/knip.md");
  });

  it("builds a shell-free invocation from the context", () => {
    expect(knipAdapter.buildInvocation(context)).toStrictEqual({
      command: "/usr/local/bin/knip",
      args: ["--reporter", "json", "--no-progress", "--no-config-hints"],
      cwd: "/repo",
      timeoutMs: 45_000,
      maxStdoutBytes: KNIP_STDOUT_LIMIT_BYTES,
      maxStderrBytes: KNIP_STDERR_LIMIT_BYTES,
    });
  });

  it("applies only to JavaScript/TypeScript stacks", () => {
    expect(knipAdapter.applicability(typescriptStack)).toBe(true);
    expect(knipAdapter.applicability(baseStack)).toBe(false);
  });

  it("is registered as the builtin Knip adapter", () => {
    expect(getAdapter("knip")).toBe(knipAdapter);
    expect(getAdaptersForTool("knip")).toContain(knipAdapter);
  });
});

describe("knip report mapping", () => {
  it("maps the recorded Knip 6 report", () => {
    const findings = expectFindings(parseReport("report.json"));
    expect(summarize(findings)).toStrictEqual([
      "knip:files medium src/unused.ts:0:0 src/unused.ts",
      "knip:dependencies medium package.json:5:22 lodash",
      "knip:devDependencies medium package.json:6:25 unused-dev",
      "knip:unlisted high src/index.ts:1:25 left-pad",
      "knip:unresolved high src/index.ts:2:8 ./missing.js",
      "knip:exports low src/lib.ts:2:17 unusedHelper",
      "knip:exports low src/lib.ts:5:14 red",
      "knip:types low src/lib.ts:3:13 UnusedType",
      "knip:types low src/lib.ts:4:13 Color",
    ]);
  });

  it("pins one finding to the full contract", () => {
    const findings = expectFindings(parseReport("report.json"));
    expect(findings[1]).toStrictEqual({
      ruleId: "tool:knip",
      source: { type: "tool", id: "knip", nativeRuleId: "knip:dependencies" },
      severity: "medium",
      category: "unused-dependency",
      title: "Unused dependency",
      message: "Knip reports lodash as an unused dependency in package.json.",
      location: { file: "package.json", line: 5, column: 22 },
      evidence: { issueType: "dependencies", name: "lodash" },
      recommendation: "Remove the dependency or use it in the project.",
    });
  });

  it("maps the recorded Knip 5 report, including top-level unused files", () => {
    const findings = expectFindings(parseReport("report-v5.json"));
    expect(summarize(findings)).toStrictEqual([
      "knip:files medium src/unused.ts:0:0 src/unused.ts",
      "knip:dependencies medium package.json:0:0 lodash",
      "knip:devDependencies medium package.json:0:0 unused-dev",
      "knip:unlisted high src/index.ts:1:26 left-pad",
      "knip:unresolved high src/index.ts:2:9 ./missing.js",
      "knip:exports low src/lib.ts:2:17 unusedHelper",
      "knip:exports low src/lib.ts:5:14 red",
      "knip:types low src/lib.ts:3:13 UnusedType",
      "knip:types low src/lib.ts:4:13 Color",
    ]);
  });

  it("returns no findings for a clean report", () => {
    expect(expectFindings(parseReport("empty.json", 0))).toStrictEqual([]);
  });

  it("maps an unknown issue type with an info fallback", () => {
    const findings = expectFindings(
      knipAdapter.parse({
        stdout: JSON.stringify({
          issues: [{ file: "src/a.ts", mystery: [{ name: "thing", line: 3, col: 2 }] }],
        }),
        stderr: "",
        process: success({ exitCode: 1 }),
      }),
    );
    expect(summarize(findings)).toStrictEqual(["knip:mystery info src/a.ts:3:2 thing"]);
    expect(findings[0]?.title).toBe("Knip issue");
    expect(findings[0]?.category).toBe("other");
  });

  it("flattens grouped issue values and keeps the parent", () => {
    const findings = expectFindings(
      knipAdapter.parse({
        stdout: JSON.stringify({
          issues: [{ file: "src/a.ts", enumMembers: { Color: ["Blue"] } }],
        }),
        stderr: "",
        process: success({ exitCode: 1 }),
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.source.nativeRuleId).toBe("knip:enumMembers");
    expect(findings[0]?.evidence).toStrictEqual({
      issueType: "enumMembers",
      name: "Blue",
      parent: "Color",
    });
  });

  it("drops invalid entries instead of trusting them", () => {
    const findings = expectFindings(
      knipAdapter.parse({
        stdout: JSON.stringify({
          issues: [
            {
              file: "src/a.ts",
              exports: [
                null,
                42,
                "okSymbol",
                { name: "", line: 0, col: -2 },
                { name: "pos", line: 3, col: 4 },
              ],
            },
          ],
        }),
        stderr: "",
        process: success({ exitCode: 1 }),
      }),
    );
    expect(summarize(findings)).toStrictEqual([
      "knip:exports low src/a.ts:0:0 okSymbol",
      "knip:exports low src/a.ts:0:0",
      "knip:exports low src/a.ts:3:4 pos",
    ]);
  });
});

describe("knip report errors", () => {
  it("rejects empty output instead of reporting a pass", () => {
    const error = expectParseError(
      knipAdapter.parse({ stdout: "", stderr: "", process: success({ exitCode: 0 }) }),
    );
    expect(error.code).toBe("RVT_PARSE_ERROR");
    expect(error.message).toBe("Knip produced no output");
  });

  it("rejects malformed JSON", () => {
    const error = expectParseError(parseReport("malformed.json"));
    expect(error.code).toBe("RVT_PARSE_ERROR");
    expect(error.message).toContain("Knip produced invalid JSON");
  });

  it("rejects a report that is not an object", () => {
    const error = expectParseError(
      knipAdapter.parse({ stdout: "[]", stderr: "", process: success({ exitCode: 1 }) }),
    );
    expect(error.message).toBe("Knip's JSON report is not an object");
  });

  it("rejects a report without issues or files", () => {
    const error = expectParseError(
      knipAdapter.parse({ stdout: "{}", stderr: "", process: success({ exitCode: 1 }) }),
    );
    expect(error.message).toBe("Knip's JSON report has neither issues nor files");
  });

  it("rejects an issue group without a file", () => {
    const error = expectParseError(
      knipAdapter.parse({
        stdout: '{"issues":[{"exports":[]}]}',
        stderr: "",
        process: success({ exitCode: 1 }),
      }),
    );
    expect(error.message).toBe("Knip's issues field contains an entry without a file");
  });

  it("reports a failed process as a typed error, never a pass", () => {
    const result = knipAdapter.parse({
      stdout: "",
      stderr: "",
      process: timeoutFailure,
    });
    expect(result).toStrictEqual({
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: "Knip could not run (RVT_PROCESS_TIMEOUT): timed out after 1000 ms",
      hint: "Check the Knip installation and the project configuration.",
    });
  });

  it("rejects an unexpected exit code with the redacted stderr excerpt", () => {
    const result = knipAdapter.parse({
      stdout: "",
      stderr: "Error: boom\n",
      process: success({ exitCode: 2, stderr: "Error: boom\n" }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("expected a parse error");
    }
    expect(result.message).toBe("Knip exited with code 2: Error: boom");
  });
});

describe("fake-knip fixture", () => {
  const fakePath = path.join(repoRoot, "fixtures/tools/knip/fake-knip.mjs");

  async function runFake(mode: string) {
    return runProcess({
      command: process.execPath,
      args: [fakePath],
      cwd: repoRoot,
      env: { KNIP_FAKE_MODE: mode },
      timeoutMs: 15_000,
      maxStdoutBytes: 1024 * 1024,
      maxStderrBytes: 1024 * 1024,
    });
  }

  it("runs and parses like the real tool", async () => {
    const result = await runFake("report");
    const parsed = knipAdapter.parse({
      stdout: result.stdout,
      stderr: result.stderr,
      process: result,
    });
    expect(expectFindings(parsed)).toHaveLength(9);
  });

  it("can simulate a crashing tool", async () => {
    const result = await runFake("crash");
    const error = expectParseError(
      knipAdapter.parse({ stdout: result.stdout, stderr: result.stderr, process: result }),
    );
    expect(error.message).toBe("Knip exited with code 2: knip: configuration could not be loaded");
  });
});
