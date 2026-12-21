import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CUSTOM_TEXT_LIMIT } from "../../src/core/result/parse-rvt-json.js";
import { parseSarif } from "../../src/core/result/parse-sarif.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function fixture(name: string): Promise<string> {
  return readFile(path.join(repoRoot, "fixtures/tools", name), "utf8");
}

function parse(text: string, secrets?: string[]) {
  return parseSarif({
    text,
    checkId: "tool:fake-scanner",
    ...(secrets === undefined ? {} : { secrets }),
  });
}

const validResult = {
  ruleId: "SC-010",
  level: "error",
  message: { text: "Something is wrong." },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: "src/a.ts" },
        region: { startLine: 2, startColumn: 3 },
      },
    },
  ],
};

function log(results: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "fake-scanner" } }, results, ...extra }],
  });
}

describe("parseSarif", () => {
  it("normalizes the recorded report and preserves the tool metadata", async () => {
    const result = parse(await fixture("sarif-report.json"));

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.tool).toEqual({ name: "fake-scanner", version: "1.2.3" });
    expect(result.findings).toHaveLength(3);
    expect(result.findings[0]).toMatchObject({
      ruleId: "SC-001",
      source: { type: "tool", id: "fake-scanner", nativeRuleId: "SC-001" },
      severity: "critical",
      category: "tool",
      title: "Unsafe eval",
      location: { file: "src/index.ts", line: 3, column: 1, endLine: 3, endColumn: 12 },
    });
    expect(result.findings[1]).toMatchObject({ severity: "medium", title: "Unused import" });
    expect(result.findings[2]).not.toHaveProperty("location");
    expect(result.findings[2]?.severity).toBe("low");
  });

  it("keeps a result without a location in the JSON findings", async () => {
    const result = parse(await fixture("sarif-no-locations.json"));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).not.toHaveProperty("location");
    }
  });

  it("rejects an unsupported SARIF version explicitly", () => {
    const result = parse(JSON.stringify({ version: "2.0.0", runs: [] }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PARSE_ERROR");
      expect(result.message).toContain("unsupported SARIF version");
    }
  });

  it("rejects invalid JSON without echoing the payload", () => {
    const result = parse(`{ "version": "2.1.0", "runs": [ { "secret": "s3cr3t-value" }`);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("not valid JSON");
      expect(result.message).not.toContain("s3cr3t-value");
    }
  });

  it("rejects a document outside the supported subset", async () => {
    const result = parse(await fixture("sarif-invalid.json"));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("supported SARIF 2.1.0 subset");
      expect(result.message).toContain("/runs/0");
    }
  });

  it("rejects an empty runs array", () => {
    expect(parse(JSON.stringify({ version: "2.1.0", runs: [] })).ok).toBe(false);
  });

  it("falls back to ruleIndex and the rule's default level", () => {
    const result = parse(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: {
              driver: {
                name: "fake-scanner",
                rules: [{ id: "SC-020", defaultConfiguration: { level: "note" } }],
              },
            },
            results: [{ ruleIndex: 0, message: { text: "no explicit level" } }],
          },
        ],
      }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings[0]).toMatchObject({
        ruleId: "SC-020",
        severity: "low",
        source: { nativeRuleId: "SC-020" },
      });
    }
  });

  it("defaults a missing level to warning and a missing rule id to unknown", () => {
    const result = parse(log([{ message: { text: "bare" } }]));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings[0]).toMatchObject({ ruleId: "unknown", severity: "medium" });
    }
  });

  it("maps security-severity thresholds before the level", () => {
    const cases: Array<[string, string]> = [
      ["9.8", "critical"],
      ["7.0", "high"],
      ["4.5", "medium"],
      ["0.1", "low"],
      ["0", "info"],
    ];
    for (const [value, severity] of cases) {
      const result = parse(
        log([{ ...validResult, level: "error", properties: { "security-severity": value } }]),
      );
      expect(result.ok && result.findings[0]?.severity).toBe(severity);
    }
  });

  it("accepts a numeric security-severity and ignores a non-numeric one", () => {
    const numeric = parse(log([{ ...validResult, properties: { "security-severity": 5 } }]));
    const bogus = parse(log([{ ...validResult, properties: { "security-severity": "n/a" } }]));

    expect(numeric.ok && numeric.findings[0]?.severity).toBe("medium");
    expect(bogus.ok && bogus.findings[0]?.severity).toBe("high");
  });

  it("normalizes Windows paths and keeps the first located result", () => {
    const result = parse(
      log([
        {
          ...validResult,
          locations: [
            { physicalLocation: { artifactLocation: { uri: "src\\windows\\file.ts" } } },
            { physicalLocation: { artifactLocation: { uri: "second.ts" } } },
          ],
        },
      ]),
    );

    expect(result.ok && result.findings[0]?.location).toEqual({ file: "src/windows/file.ts" });
  });

  it("bounds and redacts untrusted text", () => {
    const secret = "s3cr3t-value";
    const result = parse(
      log([
        {
          ...validResult,
          message: { text: `${secret} ${"x".repeat(5_000)}` },
        },
      ]),
      [secret],
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const message = result.findings[0]?.message ?? "";
      expect(message).not.toContain(secret);
      expect(message).toContain("[REDACTED]");
      expect(Array.from(message)).toHaveLength(CUSTOM_TEXT_LIMIT);
    }
  });

  it("concatenates results from multiple runs", () => {
    const result = parse(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          { tool: { driver: { name: "a" } }, results: [validResult] },
          { tool: { driver: { name: "b" } }, results: [validResult, validResult] },
        ],
      }),
    );

    expect(result.ok && result.findings).toHaveLength(3);
  });
});
