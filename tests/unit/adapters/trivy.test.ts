import { describe, expect, it } from "vitest";
import { trivyAdapter } from "../../../src/adapters/trivy/index.js";
import {
  TRIVY_STDERR_LIMIT_BYTES,
  TRIVY_STDOUT_LIMIT_BYTES,
  trivyTimeoutSeconds,
} from "../../../src/adapters/trivy/invoke.js";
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

  it("applies to every stack", () => {
    expect(trivyAdapter.applicability(baseStack)).toBe(true);
    expect(trivyAdapter.applicability(typescriptStack)).toBe(true);
  });

  it("is registered after Knip", () => {
    expect(getAdapter("trivy")).toBe(trivyAdapter);
    expect(getAdaptersForTool("trivy")).toStrictEqual([trivyAdapter]);
    expect(BUILTIN_ADAPTERS.map((adapter) => adapter.id)).toStrictEqual(["knip", "trivy"]);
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
});
