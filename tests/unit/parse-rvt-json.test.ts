import { describe, expect, it } from "vitest";
import {
  CUSTOM_TEXT_LIMIT,
  exitCodeFinding,
  parseRvtJson,
} from "../../src/core/result/parse-rvt-json.js";

const CHECK_ID = "custom:lint";

function parse(stdout: unknown, secrets?: string[]) {
  return parseRvtJson({
    stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
    checkId: CHECK_ID,
    ...(secrets === undefined ? {} : { secrets }),
  });
}

function payload(findings: unknown[]): unknown {
  return { findings };
}

const validFinding = {
  ruleId: "no-debug",
  severity: "medium",
  title: "Debug statement",
  message: "Remove the debugger statement.",
};

describe("parseRvtJson", () => {
  it("normalizes a valid payload and namespaces the rule id", () => {
    const result = parse(payload([validFinding]));

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.findings).toEqual([
      {
        ruleId: `${CHECK_ID}:no-debug`,
        source: { type: "custom", id: CHECK_ID },
        severity: "medium",
        category: "custom",
        title: "Debug statement",
        message: "Remove the debugger statement.",
        evidence: {},
      },
    ]);
  });

  it("keeps explicit category, location, evidence, recommendation and docs", () => {
    const result = parse(
      payload([
        {
          ...validFinding,
          category: "style",
          location: { file: "src/a.ts", line: 3, column: 5, endLine: 3, endColumn: 9 },
          evidence: { count: 2, flag: true, missing: null, note: "x" },
          recommendation: "Delete it.",
          documentationUrl: "https://example.test/rule",
        },
      ]),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.findings[0]).toMatchObject({
      category: "style",
      location: { file: "src/a.ts", line: 3, column: 5, endLine: 3, endColumn: 9 },
      evidence: { count: 2, flag: true, missing: null, note: "x" },
      recommendation: "Delete it.",
      documentationUrl: "https://example.test/rule",
    });
  });

  it("accepts an empty findings list", () => {
    const result = parse(payload([]));

    expect(result).toEqual({ ok: true, findings: [] });
  });

  it("rejects invalid JSON with a bounded reason", () => {
    const result = parse(`{ "findings": [`);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.code).toBe("RVT_PARSE_ERROR");
    expect(result.message).toContain("not valid JSON");
  });

  it("rejects non-object documents and unknown top-level keys", () => {
    for (const value of [null, [], "findings", { findings: [], extra: 1 }]) {
      expect(parse(value).ok).toBe(false);
    }
  });

  it("rejects a payload without findings", () => {
    expect(parse({}).ok).toBe(false);
  });

  it("rejects unknown finding keys", () => {
    const result = parse(payload([{ ...validFinding, source: { type: "builtin", id: "x" } }]));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("/findings/0");
    }
  });

  it("rejects missing required fields and invalid values", () => {
    const cases: unknown[] = [
      { ...validFinding, ruleId: undefined },
      { ...validFinding, severity: "blocker" },
      { ...validFinding, location: { file: "a.ts", line: 0 } },
      { ...validFinding, evidence: { nested: { a: 1 } } },
      { ...validFinding, title: "" },
    ];

    for (const finding of cases) {
      expect(parse(payload([finding])).ok).toBe(false);
    }
  });

  it("bounds long text and evidence values", () => {
    const result = parse(
      payload([
        {
          ...validFinding,
          message: "x".repeat(5_000),
          evidence: { long: "y".repeat(2_000) },
        },
      ]),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(Array.from(result.findings[0]?.message ?? "")).toHaveLength(CUSTOM_TEXT_LIMIT);
    expect(Array.from(String(result.findings[0]?.evidence.long))).toHaveLength(500);
  });

  it("redacts supplied secret values from every text field", () => {
    const secret = "s3cr3t-value";
    const result = parse(
      payload([
        {
          ...validFinding,
          title: `failed with ${secret}`,
          message: `token ${secret}`,
          evidence: { detail: secret },
        },
      ]),
      [secret],
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const serialized = JSON.stringify(result.findings);
    expect(serialized).not.toContain(secret);
    expect(serialized).toContain("[REDACTED]");
  });

  it("never echoes the raw payload in an error", () => {
    const secret = "s3cr3t-value";
    const result = parse(`{ "findings": [ { "message": "${secret}" } ]`, [secret]);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).not.toContain(secret);
    }
  });
});

describe("exitCodeFinding", () => {
  it("reports a non-zero exit as one finding with the exit code", () => {
    const finding = exitCodeFinding({
      checkId: CHECK_ID,
      exitCode: 2,
      signal: null,
      severity: "high",
    });

    expect(finding).toMatchObject({
      ruleId: CHECK_ID,
      source: { type: "custom", id: CHECK_ID },
      severity: "high",
      category: "custom",
      evidence: { exitCode: 2 },
    });
    expect(finding.message).toContain("exited with code 2");
  });

  it("names the signal when the process was terminated", () => {
    const finding = exitCodeFinding({
      checkId: CHECK_ID,
      exitCode: null,
      signal: "SIGKILL",
      severity: "high",
    });

    expect(finding.message).toContain("terminated by SIGKILL");
    expect(finding.evidence).toEqual({ exitCode: null });
  });

  it("appends the redacted stderr excerpt when one is supplied", () => {
    const finding = exitCodeFinding({
      checkId: CHECK_ID,
      exitCode: 1,
      signal: null,
      severity: "medium",
      stderrExcerpt: "boom",
    });

    expect(finding.message).toContain(": boom");
  });
});
