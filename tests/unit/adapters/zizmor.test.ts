import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { zizmorAdapter } from "../../../src/adapters/zizmor/index.js";
import {
  ZIZMOR_STDERR_LIMIT_BYTES,
  ZIZMOR_STDOUT_LIMIT_BYTES,
  buildZizmorInvocation,
} from "../../../src/adapters/zizmor/invoke.js";
import { mapZizmorIssues } from "../../../src/adapters/zizmor/map.js";
import { parseZizmorOutput } from "../../../src/adapters/zizmor/parse.js";
import { defaultConfig, mergeConfig } from "../../../src/core/config/defaults.js";
import {
  type AdapterContext,
  getAdapter,
  getAdaptersForTool,
} from "../../../src/core/registry/adapters.js";
import type { StackModel } from "../../../src/core/stack/model.js";
import type { ProcessFailure, ProcessSuccess } from "../../../src/process/exec.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readFixture(name: string): string {
  return readFileSync(path.join(repoRoot, "fixtures/tools/zizmor", name), "utf8");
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

function context(online = false): AdapterContext {
  const config = defaultConfig();
  config.tools.zizmor.online = online;
  return {
    root: "/repo",
    stack: workflowStack,
    tool: { id: "zizmor", path: "/usr/local/bin/zizmor", version: "1.33.1" },
    timeoutMs: 45_000,
    config,
  };
}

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

function failure(overrides: Partial<ProcessFailure> = {}): ProcessFailure {
  return {
    ok: false,
    code: "RVT_PROCESS_TIMEOUT",
    message: "timed out",
    exitCode: null,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 1,
    ...overrides,
  };
}

describe("zizmor adapter registry", () => {
  it("is registered for its tool", () => {
    expect(getAdapter("zizmor")).toBe(zizmorAdapter);
    expect(getAdaptersForTool("zizmor")).toEqual([zizmorAdapter]);
    expect(zizmorAdapter.checkId).toBe("tool:zizmor");
    expect(zizmorAdapter.docs).toBe("docs/tools/zizmor.md");
  });

  it("is applicable only when the stack has GitHub workflows", () => {
    expect(zizmorAdapter.applicability(workflowStack)).toBe(true);
    expect(zizmorAdapter.applicability(baseStack)).toBe(false);
  });
});

describe("buildZizmorInvocation", () => {
  it("runs offline by default with the JSON v1 format", () => {
    expect(buildZizmorInvocation(context())).toStrictEqual({
      command: "/usr/local/bin/zizmor",
      args: ["--format=json-v1", "--offline", "."],
      cwd: "/repo",
      timeoutMs: 45_000,
      maxStdoutBytes: ZIZMOR_STDOUT_LIMIT_BYTES,
      maxStderrBytes: ZIZMOR_STDERR_LIMIT_BYTES,
    });
  });

  it("drops --offline only when the config opts into online mode", () => {
    const config = mergeConfig({ version: 1, tools: { zizmor: { online: true } } });
    const spec = buildZizmorInvocation({ ...context(), config });

    expect(spec.args).toEqual(["--format=json-v1", "."]);
  });
});

describe("parseZizmorOutput", () => {
  it("reads the recorded real report and normalizes locations", () => {
    const parsed = parseZizmorOutput(readFixture("report.json"));

    if (!parsed.ok) {
      throw new Error(`expected a parsed report: ${parsed.message}`);
    }
    expect(parsed.issues).toHaveLength(14);
    expect(parsed.issues.map((issue) => issue.audit)).toContain("artipacked");
    expect(parsed.issues.map((issue) => issue.audit)).toContain("unpinned-uses");
    const first = parsed.issues[0];
    expect(first).toMatchObject({
      audit: "artipacked",
      severity: "Medium",
      confidence: "Low",
      file: ".github/workflows/ci.yml",
      // zizmor reports row 6 (0-based), RVT is 1-based everywhere.
      line: 7,
      column: 9,
    });
    // A whole-file finding at row 0 must become line 1, never line 0.
    expect(
      parsed.issues.some(
        (issue) => issue.file === ".github/workflows/node-version.yml" && issue.line === 1,
      ),
    ).toBe(true);
  });

  it("accepts the empty document of a clean run", () => {
    expect(parseZizmorOutput(readFixture("empty.json"))).toEqual({ ok: true, issues: [] });
  });

  it("rejects malformed JSON instead of passing", () => {
    const parsed = parseZizmorOutput(readFixture("malformed.json"));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    expect(parsed.code).toBe("RVT_PARSE_ERROR");
    expect(parsed.message).toContain("not valid JSON");
  });

  it("rejects a document that is not an array", () => {
    const parsed = parseZizmorOutput('{"findings": []}');

    expect(parsed.ok).toBe(false);
  });

  it("rejects an entry without an audit id", () => {
    const parsed = parseZizmorOutput('[{"determinations":{"severity":"High"}}]');

    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toContain("no audit id");
    }
  });

  it("rejects an entry without a severity", () => {
    const parsed = parseZizmorOutput('[{"ident":"artipacked","determinations":{}}]');

    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.message).toContain("no severity");
    }
  });

  it("keeps a finding without a primary location but never invents one", () => {
    const parsed = parseZizmorOutput(
      '[{"ident":"artipacked","desc":"d","determinations":{"severity":"High"},"locations":[]}]',
    );

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.issues).toHaveLength(1);
      expect(parsed.issues[0]?.file).toBeUndefined();
      expect(parsed.issues[0]?.line).toBeUndefined();
    }
  });
});

describe("mapZizmorIssues", () => {
  it("preserves the audit id and maps severities explicitly", () => {
    const findings = mapZizmorIssues([
      {
        audit: "excessive-permissions",
        description: "overly broad permissions",
        severity: "High",
        confidence: "Medium",
        file: ".github/workflows/ci.yml",
        line: 4,
        column: 3,
        message: "workflow has excessive permissions",
      },
      {
        audit: "artipacked",
        description: "credential persistence",
        severity: "Informational",
      },
      {
        audit: "unknown-audit",
        description: "unknown severity",
        severity: "mystery",
      },
    ]);

    expect(findings[0]).toMatchObject({
      ruleId: "tool:zizmor",
      source: { type: "tool", id: "zizmor", nativeRuleId: "zizmor:excessive-permissions" },
      severity: "high",
      category: "ci",
      location: { file: ".github/workflows/ci.yml", line: 4, column: 3 },
      evidence: { audit: "excessive-permissions", confidence: "Medium" },
    });
    expect(findings[1]?.severity).toBe("info");
    expect(findings[2]?.severity).toBe("medium");
  });
});

describe("zizmorAdapter.parse", () => {
  const parse = (result: ProcessSuccess | ProcessFailure) =>
    zizmorAdapter.parse({ stdout: result.stdout, stderr: result.stderr, process: result });

  it("passes a clean run with the empty document", () => {
    expect(parse(success({ exitCode: 0, stdout: "[]" }))).toEqual({ ok: true, findings: [] });
  });

  it("maps findings exit codes to findings, never to a pass", () => {
    const result = parse(success({ exitCode: 14, stdout: readFixture("report.json") }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings).toHaveLength(14);
    }
  });

  it("rejects a findings exit code with an empty document", () => {
    const result = parse(success({ exitCode: 14, stdout: "[]" }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("reported no findings");
    }
  });

  it("reports a no-inputs exit code as an error, not as not applicable", () => {
    const result = parse(success({ exitCode: 3 }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("no workflow inputs");
    }
  });

  it("reports exit 1 and 2 as errors with a redacted excerpt", () => {
    for (const exitCode of [1, 2]) {
      const result = parse(
        success({ exitCode, stderr: "boom token=ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa" }),
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain(`exited with code ${exitCode}`);
        expect(result.message).not.toContain("ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa");
      }
    }
  });

  it("rejects empty stdout on a zero exit instead of passing", () => {
    const result = parse(success({ exitCode: 0 }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("no JSON output");
    }
  });

  it("reports process failures as typed errors", () => {
    const result = parse(failure());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PARSE_ERROR");
      expect(result.message).toContain("RVT_PROCESS_TIMEOUT");
    }
  });
});
