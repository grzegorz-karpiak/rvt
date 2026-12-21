import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../../src/core/config/defaults.js";
import { trivyAdapter } from "../../../src/adapters/trivy/index.js";
import {
  TRIVY_STDERR_LIMIT_BYTES,
  TRIVY_STDOUT_LIMIT_BYTES,
  trivyTimeoutSeconds,
} from "../../../src/adapters/trivy/invoke.js";
import { mapTrivyFindings } from "../../../src/adapters/trivy/map.js";
import { parseTrivyReport } from "../../../src/adapters/trivy/parse.js";
import {
  type AdapterContext,
  BUILTIN_ADAPTERS,
  getAdapter,
  getAdaptersForTool,
} from "../../../src/core/registry/adapters.js";
import type { StackModel } from "../../../src/core/stack/model.js";
import type { ProcessFailure, ProcessSuccess } from "../../../src/process/exec.js";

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
  tool: { id: "trivy", path: "/usr/local/bin/trivy", version: "0.58.1" },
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

describe("trivy adapter definition", () => {
  it("declares its identity, defaults and docs", () => {
    expect(trivyAdapter.id).toBe("trivy");
    expect(trivyAdapter.checkId).toBe("tool:trivy");
    expect(trivyAdapter.toolId).toBe("trivy");
    expect(trivyAdapter.displayName).toBe("Trivy");
    expect(trivyAdapter.defaultTimeoutMs).toBe(600_000);
    expect(trivyAdapter.docs).toBe("docs/tools/trivy.md");
  });

  it("builds the planned shell-free invocation", () => {
    expect(trivyAdapter.buildInvocation(context)).toStrictEqual({
      command: "/usr/local/bin/trivy",
      args: [
        "fs",
        "--scanners",
        "vuln,secret",
        "--format",
        "json",
        "--no-progress",
        "--quiet",
        "--skip-db-update",
        "--skip-check-update",
        "--skip-version-check",
        "--disable-telemetry",
        "--exit-code",
        "0",
        "--timeout",
        "45s",
        ".",
      ],
      cwd: "/repo",
      timeoutMs: 45_000,
      maxStdoutBytes: TRIVY_STDOUT_LIMIT_BYTES,
      maxStderrBytes: TRIVY_STDERR_LIMIT_BYTES,
    });
  });

  it("passes every flag that keeps Trivy offline", () => {
    const args = trivyAdapter.buildInvocation(context).args;
    for (const flag of [
      "--skip-db-update",
      "--skip-check-update",
      "--skip-version-check",
      "--disable-telemetry",
    ]) {
      expect(args).toContain(flag);
    }
  });

  it("applies to every stack", () => {
    expect(trivyAdapter.applicability(baseStack)).toBe(true);
    expect(trivyAdapter.applicability(typescriptStack)).toBe(true);
  });

  it("is registered after Knip", () => {
    expect(getAdapter("trivy")).toBe(trivyAdapter);
    expect(getAdaptersForTool("trivy")).toStrictEqual([trivyAdapter]);
    expect(BUILTIN_ADAPTERS.map((adapter) => adapter.id)).toStrictEqual([
      "knip",
      "trivy",
      "actionlint",
      "zizmor",
    ]);
  });
});

describe("trivy timeout conversion", () => {
  it("rounds milliseconds up to whole seconds with a one-second floor", () => {
    expect(trivyTimeoutSeconds(600_000)).toBe(600);
    expect(trivyTimeoutSeconds(1_500)).toBe(2);
    expect(trivyTimeoutSeconds(1)).toBe(1);
    expect(trivyTimeoutSeconds(0)).toBe(1);
  });
});

describe("trivy run interpretation", () => {
  it("reports a process failure as a typed parse error", () => {
    const result = trivyAdapter.parse({ stdout: "", stderr: "", process: timeoutFailure });
    expect(result).toMatchObject({ ok: false, code: "RVT_PARSE_ERROR" });
    if (result.ok) {
      throw new Error("expected a parse error");
    }
    expect(result.message).toContain("RVT_PROCESS_TIMEOUT");
  });

  it("reports a non-zero exit with a single-line stderr excerpt", () => {
    const result = trivyAdapter.parse({
      stdout: "",
      stderr: "FATAL failed to load the vulnerability DB\nsecond line\n",
      process: success({ exitCode: 1 }),
    });
    expect(result).toMatchObject({ ok: false, code: "RVT_PARSE_ERROR" });
    if (result.ok) {
      throw new Error("expected a parse error");
    }
    expect(result.message).toBe(
      "Trivy exited with code 1: FATAL failed to load the vulnerability DB second line",
    );
  });

  it("never passes a successful run before the strict parser exists", () => {
    const result = trivyAdapter.parse({ stdout: "{}", stderr: "", process: success() });
    expect(result.ok).toBe(false);
  });

  it("maps the recorded missing-database stderr to a note with an update hint", () => {
    const result = trivyAdapter.parse({
      stdout: "",
      stderr: readFixture("db-missing.txt"),
      process: success({ exitCode: 1 }),
    });

    expect(result).toMatchObject({ ok: true, findings: [] });
    if (!result.ok) {
      throw new Error("expected a successful interpretation");
    }
    expect(result.note).toContain("trivy fs --download-db-only");
  });

  it("redacts secrets from the stderr excerpt of an operational error", () => {
    const result = trivyAdapter.parse({
      stdout: "",
      stderr: "FATAL could not push: PASSWORD=hunter2hunter2 https://user:s3cret@example.com\n",
      process: success({ exitCode: 1 }),
    });

    expect(result.ok).toBe(false);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("hunter2hunter2");
    expect(serialized).not.toContain("s3cret");
  });
});

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function readFixture(name: string): string {
  return readFileSync(path.join(repoRoot, "fixtures/tools/trivy", name), "utf8");
}

function findingsOf(stdout: string) {
  const parsed = parseTrivyReport(stdout);
  if (!parsed.ok) {
    throw new Error(`expected a parsed report, got: ${parsed.message}`);
  }
  return parsed.findings;
}

function parseErrorOf(stdout: string) {
  const parsed = parseTrivyReport(stdout);
  if (parsed.ok) {
    throw new Error("expected a parse error");
  }
  return parsed;
}

describe("trivy report parsing", () => {
  it("parses recorded vulnerability results and keeps only contract fields", () => {
    const findings = findingsOf(readFixture("vuln.json"));
    expect(findings).toHaveLength(4);
    expect(findings[0]).toStrictEqual({
      kind: "vulnerability",
      target: "package-lock.json",
      vulnerabilityId: "CVE-2020-8203",
      packageName: "lodash",
      installedVersion: "4.17.15",
      fixedVersion: "4.17.19",
      severity: "HIGH",
    });
    expect(findings[2]).toMatchObject({
      target: "packages/web/package-lock.json",
      vulnerabilityId: "CVE-2021-3749",
      packageName: "axios",
      installedVersion: "0.21.1",
      fixedVersion: "0.21.2",
    });
  });

  it("parses recorded secrets and never keeps Match or Code", () => {
    const findings = findingsOf(readFixture("secret.json"));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toStrictEqual({
      kind: "secret",
      target: "src/tokens.ts",
      ruleId: "aws-access-key-id",
      category: "AWS",
      severity: "CRITICAL",
      startLine: 1,
      endLine: 1,
    });
    const serialized = JSON.stringify(findings);
    expect(serialized).not.toContain("Match");
    expect(serialized).not.toContain("Code");
  });

  it("parses a mixed report in document order", () => {
    const findings = findingsOf(readFixture("mixed.json"));
    expect(findings).toHaveLength(6);
    expect(findings.map((finding) => finding.kind)).toStrictEqual([
      "vulnerability",
      "vulnerability",
      "vulnerability",
      "vulnerability",
      "secret",
      "secret",
    ]);
    expect(findings.map((finding) => finding.target)).toStrictEqual([
      "package-lock.json",
      "package-lock.json",
      "packages/web/package-lock.json",
      "packages/web/package-lock.json",
      "src/tokens.ts",
      "src/tokens.ts",
    ]);
  });

  it("never carries a raw secret value out of Match or Code", () => {
    const rawSecret = "AKIAIOSFODNN7EXAMPLE";
    const document = JSON.stringify({
      SchemaVersion: 2,
      Results: [
        {
          Target: "src/aws.ts",
          Class: "secret",
          Secrets: [
            {
              RuleID: "aws-access-key-id",
              Category: "AWS",
              Severity: "CRITICAL",
              StartLine: 3,
              EndLine: 3,
              Match: `export const key = "${rawSecret}";`,
              Code: {
                Lines: [
                  { Number: 3, Content: `export const key = "${rawSecret}";`, IsCause: true },
                ],
              },
            },
          ],
        },
      ],
    });
    const serialized = JSON.stringify(mapTrivyFindings(findingsOf(document)));
    expect(serialized).not.toContain(rawSecret);
  });

  it("accepts a report without results as an empty report", () => {
    expect(findingsOf('{"SchemaVersion":2}')).toStrictEqual([]);
    expect(findingsOf('{"SchemaVersion":2,"Results":null}')).toStrictEqual([]);
    expect(findingsOf('{"SchemaVersion":2,"Results":[]}')).toStrictEqual([]);
  });

  it("rejects empty output", () => {
    expect(parseErrorOf("").message).toContain("no output");
    expect(parseErrorOf("   \n").message).toContain("no output");
  });

  it("rejects malformed JSON", () => {
    const error = parseErrorOf(readFixture("malformed.json"));
    expect(error.code).toBe("RVT_PARSE_ERROR");
    expect(error.message).toContain("invalid JSON");
  });

  it("rejects a missing, non-numeric or unsupported SchemaVersion", () => {
    expect(parseErrorOf("{}").message).toContain("SchemaVersion");
    expect(parseErrorOf('{"SchemaVersion":"2"}').message).toContain("SchemaVersion");
    expect(parseErrorOf('{"SchemaVersion":1}').message).toContain("SchemaVersion");
    expect(parseErrorOf("[]").message).toContain("object");
  });

  it("rejects a structurally invalid Results document", () => {
    expect(parseErrorOf('{"SchemaVersion":2,"Results":{}}').message).toContain("Results");
    expect(parseErrorOf('{"SchemaVersion":2,"Results":[null]}').message).toContain("Results");
    expect(parseErrorOf('{"SchemaVersion":2,"Results":[{"Target":""}]}').message).toContain(
      "Target",
    );
    expect(
      parseErrorOf('{"SchemaVersion":2,"Results":[{"Target":"a","Vulnerabilities":[{}]}]}').message,
    ).toContain("VulnerabilityID");
    expect(
      parseErrorOf('{"SchemaVersion":2,"Results":[{"Target":"a","Secrets":[{"RuleID":" "}]}]}')
        .message,
    ).toContain("RuleID");
  });
});

describe("trivy finding mapping", () => {
  it("maps a vulnerability with native id, severity and location", () => {
    const [finding] = mapTrivyFindings(findingsOf(readFixture("vuln.json")).slice(0, 1));
    expect(finding).toStrictEqual({
      ruleId: "tool:trivy",
      source: { type: "tool", id: "trivy", nativeRuleId: "trivy:CVE-2020-8203" },
      severity: "high",
      category: "vulnerability",
      title: "Vulnerable dependency",
      message: "lodash@4.17.15 is affected by CVE-2020-8203; fixed in 4.17.19.",
      location: { file: "package-lock.json" },
      evidence: {
        fixedVersion: "4.17.19",
        installedVersion: "4.17.15",
        package: "lodash",
        severity: "HIGH",
        vulnerabilityId: "CVE-2020-8203",
      },
      recommendation: "Upgrade to 4.17.19 or later.",
    });
  });

  it("maps a secret without ever carrying the secret value", () => {
    const [finding] = mapTrivyFindings(findingsOf(readFixture("secret.json")).slice(0, 1));
    expect(finding).toMatchObject({
      ruleId: "tool:trivy",
      source: { type: "tool", id: "trivy", nativeRuleId: "trivy:secret:aws-access-key-id" },
      severity: "critical",
      category: "secret",
      title: "Exposed secret",
      message: "Trivy detected a secret (AWS) in src/tokens.ts at line 1.",
      location: { file: "src/tokens.ts", line: 1, endLine: 1 },
      evidence: { ruleId: "aws-access-key-id", category: "AWS" },
      recommendation: "Remove the secret from the repository and rotate it.",
    });
  });

  it("never serializes the recorded secret sentinels", () => {
    const serialized = JSON.stringify(mapTrivyFindings(findingsOf(readFixture("secret.json"))));
    expect(serialized).not.toContain("********************");
    expect(serialized).not.toContain("githubToken");
  });

  it("maps every documented severity and never guesses upward", () => {
    const cases = [
      ["CRITICAL", "critical"],
      ["HIGH", "high"],
      ["MEDIUM", "medium"],
      ["LOW", "low"],
      ["UNKNOWN", "info"],
      ["UNRECOGNIZED", "info"],
    ] as const;
    for (const [native, expected] of cases) {
      const [finding] = mapTrivyFindings([
        { kind: "vulnerability", target: "a", vulnerabilityId: "CVE-X", severity: native },
      ]);
      expect(finding?.severity).toBe(expected);
    }
    const [missing] = mapTrivyFindings([
      { kind: "vulnerability", target: "a", vulnerabilityId: "CVE-X" },
    ]);
    expect(missing?.severity).toBe("info");
  });
});
