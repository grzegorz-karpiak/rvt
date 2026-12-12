import { describe, expect, it } from "vitest";
import {
  type ExitCode,
  type ResultEnvelope,
  summarize,
  validateResultEnvelope,
} from "../../src/core/result/envelope.js";
import type {
  CheckExecution,
  Finding,
  OverallStatus,
  Severity,
} from "../../src/core/result/types.js";
import type { StackModel } from "../../src/core/stack/model.js";
import { renderJson } from "../../src/reporters/json.js";
import { renderTerminal } from "../../src/reporters/terminal.js";

const stack: StackModel = {
  root: "/repo",
  packageManagers: [{ name: "pnpm", evidence: [] }],
  languages: [
    { name: "javascript", evidence: [] },
    { name: "typescript", evidence: [] },
  ],
  workspaces: [{ id: ".", name: "example", path: ".", kind: "root", packageManager: "pnpm" }],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: "RVT-TEST-001",
    source: { type: "builtin", id: "rvt-core" },
    severity: "medium",
    category: "package-metadata",
    title: "Test finding",
    message: "Test finding message.",
    evidence: {},
    ...overrides,
  };
}

function check(overrides: Partial<CheckExecution> & Pick<CheckExecution, "checkId" | "status">) {
  return {
    kind: "builtin" as const,
    scope: { type: "repository" as const },
    findings: [],
    durationMs: 1,
    ...overrides,
  } satisfies CheckExecution;
}

interface EnvelopeOptions {
  checks?: CheckExecution[];
  findings?: Finding[];
  status?: OverallStatus;
  exitCode?: ExitCode;
  severityThreshold?: Severity;
}

function envelope(options: EnvelopeOptions = {}): ResultEnvelope {
  const checks = options.checks ?? [];
  const findings = options.findings ?? [];
  return {
    schemaVersion: "1.0",
    rvtVersion: "0.1.0-test",
    run: {
      profile: "quick",
      root: "/repo",
      startedAt: "2026-12-16T09:00:00.000Z",
      durationMs: 7,
      config: { path: null, source: "defaults", hash: null },
      exitCode: options.exitCode ?? 0,
      status: options.status ?? "passed",
    },
    stack,
    checks,
    findings,
    summary: summarize(checks, findings, options.severityThreshold),
  };
}

const ESCAPE = String.fromCharCode(27);

function stripAnsi(text: string): string {
  return text
    .split(ESCAPE)
    .map((part, index) => (index === 0 ? part : part.slice(part.indexOf("m") + 1)))
    .join("");
}

const highFinding = finding({
  ruleId: "RVT-PKG-001",
  severity: "high",
  title: "Manifest name is missing or empty",
  message: 'package.json: "name" expected a non-empty string.',
  location: { file: "package.json", line: 3 },
  recommendation: 'Set "name" to a non-empty string.',
});

const blockedEnvelope = envelope({
  checks: [
    check({ checkId: "builtin:RVT-PKG-001", status: "failed", findings: [highFinding, finding()] }),
    check({
      checkId: "builtin:RVT-TEST-002",
      status: "unavailable",
      reason: "cannot read package.json (EACCES)",
    }),
  ],
  findings: [highFinding, finding()],
  status: "blocked",
  exitCode: 1,
});

describe("renderJson", () => {
  it("writes exactly one pretty JSON document with a trailing newline", () => {
    const output = renderJson(blockedEnvelope);

    expect(output.startsWith('{\n  "schemaVersion": "1.0",')).toBe(true);
    expect(output.endsWith("\n")).toBe(true);
    expect(output.endsWith("\n\n")).toBe(false);
    expect(JSON.parse(output)).toEqual(blockedEnvelope);
  });

  it("emits a document that satisfies the result contract", () => {
    const parsed: unknown = JSON.parse(renderJson(blockedEnvelope));

    expect(validateResultEnvelope(parsed)).toEqual([]);
  });

  it("is byte-identical for the same envelope", () => {
    expect(renderJson(blockedEnvelope)).toBe(renderJson(blockedEnvelope));
  });

  it("escapes control characters instead of emitting terminal escapes", () => {
    const output = renderJson(
      envelope({
        findings: [finding({ message: "bad \u001b[31mred" })],
        status: "passed_with_warnings",
      }),
    );

    expect(output).not.toContain("\u001b");
    expect(output).toContain("\\u001b");
  });

  it("keeps an error status and its reason", () => {
    const output = renderJson(
      envelope({
        checks: [
          check({ checkId: "builtin:RVT-TEST-004", status: "error", reason: "parser crashed" }),
        ],
        status: "incomplete",
        exitCode: 2,
      }),
    );
    const parsed = JSON.parse(output) as ResultEnvelope;

    expect(parsed.checks[0]).toMatchObject({ status: "error", reason: "parser crashed" });
  });
});

describe("renderTerminal", () => {
  it("renders a passed envelope as the documented layout", () => {
    const output = renderTerminal(
      envelope({ checks: [check({ checkId: "builtin:RVT-PKG-001", status: "passed" })] }),
    );

    expect(output).toBe(
      [
        "RVT 0.1.0-test  profile=quick  fail-on=high  project=example (pnpm)",
        "Stack: JavaScript, TypeScript",
        "",
        "Checks: 1 passed",
        "Findings: none",
        "",
        "Result: PASSED  exit 0",
        "",
      ].join("\n"),
    );
  });

  it("renders findings with location, recommendation and the blocking result", () => {
    const output = renderTerminal(blockedEnvelope);

    expect(output).toBe(
      [
        "RVT 0.1.0-test  profile=quick  fail-on=high  project=example (pnpm)",
        "Stack: JavaScript, TypeScript",
        "",
        "Checks: 1 failed, 1 unavailable",
        "Findings: 1 high, 1 medium",
        "",
        "HIGH  RVT-PKG-001  Manifest name is missing or empty",
        '  package.json:3  package.json: "name" expected a non-empty string.',
        '  → Set "name" to a non-empty string.',
        "",
        "MEDIUM  RVT-TEST-001  Test finding",
        "  Test finding message.",
        "",
        "UNAVAILABLE  builtin:RVT-TEST-002  cannot read package.json (EACCES)",
        "",
        "Result: BLOCKED (1 blocking finding)  exit 1",
        "",
      ].join("\n"),
    );
  });

  it("prints reasons for checks that did not run and never treats not_applicable as a warning", () => {
    const output = renderTerminal(
      envelope({
        checks: [
          check({ checkId: "builtin:RVT-TEST-001", status: "passed" }),
          check({ checkId: "builtin:RVT-TEST-002", status: "skipped", reason: "no test script" }),
          check({
            checkId: "builtin:RVT-TEST-003",
            status: "not_applicable",
            reason: "no Dockerfile",
          }),
        ],
        findings: [finding()],
        status: "passed_with_warnings",
      }),
    );

    expect(output).toBe(
      [
        "RVT 0.1.0-test  profile=quick  fail-on=high  project=example (pnpm)",
        "Stack: JavaScript, TypeScript",
        "",
        "Checks: 1 passed, 1 skipped, 1 not applicable",
        "Findings: 1 medium",
        "",
        "MEDIUM  RVT-TEST-001  Test finding",
        "  Test finding message.",
        "",
        "SKIPPED  builtin:RVT-TEST-002  no test script",
        "NOT APPLICABLE  builtin:RVT-TEST-003  no Dockerfile",
        "",
        "Result: PASSED WITH WARNINGS  exit 0",
        "",
      ].join("\n"),
    );
  });

  it("renders an error status with its reason and never as a pass", () => {
    const output = renderTerminal(
      envelope({
        checks: [
          check({ checkId: "builtin:RVT-TEST-004", status: "error", reason: "parser crashed" }),
        ],
        status: "incomplete",
        exitCode: 2,
      }),
    );

    expect(output).toContain("Checks: 1 error");
    expect(output).toContain("ERROR  builtin:RVT-TEST-004  parser crashed");
    expect(output).toContain("Result: INCOMPLETE  exit 2");
    expect(output).not.toContain("PASSED");
  });

  it("adds ANSI colors only when asked and keeps the text identical", () => {
    const plain = renderTerminal(blockedEnvelope);
    const colored = renderTerminal(blockedEnvelope, { color: true });

    expect(plain).not.toContain("\u001b[");
    expect(colored).toContain("\u001b[");
    expect(stripAnsi(colored)).toBe(plain);
  });

  it("strips control characters from project data", () => {
    const output = renderTerminal(
      envelope({
        findings: [finding({ message: "bad \u001b[31mred\u001b[39m text" })],
        status: "passed",
      }),
    );

    expect(output).not.toContain("\u001b");
    expect(output).toContain("bad [31mred[39m text");
  });

  it("is deterministic for the same envelope", () => {
    expect(renderTerminal(blockedEnvelope)).toBe(renderTerminal(blockedEnvelope));
  });
});
