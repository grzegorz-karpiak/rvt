import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EffectiveCustomTool } from "../../src/core/config/defaults.js";
import { executeCustomTools } from "../../src/core/registry/custom-tools.js";

const created: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rvt-custom-tool-"));
  created.push(dir);
  return dir;
}

/** Writes a small Node script, so tests need no external binaries. */
async function script(body: string): Promise<{ dir: string; file: string }> {
  const dir = await tempDir();
  const file = path.join(dir, "script.cjs");
  await writeFile(file, body, "utf8");
  return { dir, file };
}

function tool(overrides: Partial<EffectiveCustomTool> = {}): EffectiveCustomTool {
  return {
    id: "scanner",
    checkId: "tool:scanner",
    enabled: true,
    profiles: ["ci", "release"],
    command: { command: process.execPath, args: [] },
    cwd: ".",
    env: { mode: "inherit", allow: [], set: {} },
    timeoutMs: 5_000,
    output: "sarif",
    severity: "high",
    ...overrides,
  };
}

/** A tool that runs `file` with the current Node executable. */
function nodeTool(
  file: string,
  dir: string,
  overrides: Partial<EffectiveCustomTool> = {},
): EffectiveCustomTool {
  return tool({ command: { command: process.execPath, args: [file] }, cwd: dir, ...overrides });
}

function sarif(results: unknown[]): string {
  return JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "fake-scanner", version: "1.0.0" } },
        results,
      },
    ],
  });
}

const sarifResult = {
  ruleId: "SC-001",
  level: "error",
  message: { text: "Avoid eval()." },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: "src/index.ts" },
        region: { startLine: 3 },
      },
    },
  ],
};

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("executeCustomTools", () => {
  it("normalizes SARIF findings with the original tool name and native rule id", async () => {
    const { dir, file } = await script(
      `process.stdout.write(${JSON.stringify(sarif([sarifResult]))});`,
    );
    const { runs } = await executeCustomTools({ root: dir, tools: [nodeTool(file, dir)] });

    const execution = runs[0]?.execution;
    expect(execution).toMatchObject({ checkId: "tool:scanner", kind: "tool", status: "failed" });
    expect(execution?.findings[0]).toMatchObject({
      ruleId: "SC-001",
      source: { type: "tool", id: "fake-scanner", nativeRuleId: "SC-001" },
      severity: "high",
      location: { file: "src/index.ts", line: 3 },
    });
  });

  it("reports invalid SARIF as an error, never an empty pass", async () => {
    const { dir, file } = await script('process.stdout.write("not sarif");');
    const { runs } = await executeCustomTools({ root: dir, tools: [nodeTool(file, dir)] });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("RVT_PARSE_ERROR");
  });

  it("passes when a valid SARIF has no results and the scanner exits 0", async () => {
    const { dir, file } = await script(`process.stdout.write(${JSON.stringify(sarif([]))});`);
    const { runs } = await executeCustomTools({ root: dir, tools: [nodeTool(file, dir)] });

    expect(runs[0]?.execution).toMatchObject({ status: "passed", findings: [] });
  });

  it("errors when the scanner exits non-zero without findings", async () => {
    const { dir, file } = await script(
      `process.stdout.write(${JSON.stringify(sarif([]))}); process.exitCode = 2;`,
    );
    const { runs } = await executeCustomTools({ root: dir, tools: [nodeTool(file, dir)] });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("exited with code 2");
  });

  it("reads an rvt-json scanner with the tool source and the configured severity fallback", async () => {
    const payload = JSON.stringify({
      findings: [{ ruleId: "X-1", title: "t", message: "m" }],
    });
    const { dir, file } = await script(`process.stdout.write(${JSON.stringify(payload)});`);
    const { runs } = await executeCustomTools({
      root: dir,
      tools: [nodeTool(file, dir, { output: "rvt-json", severity: "medium" })],
    });

    expect(runs[0]?.execution.findings[0]).toMatchObject({
      ruleId: "tool:scanner:X-1",
      source: { type: "tool", id: "scanner" },
      severity: "medium",
    });
  });

  it("reports a disabled tool as skipped", async () => {
    const dir = await tempDir();
    const { runs } = await executeCustomTools({
      root: dir,
      tools: [tool({ enabled: false, cwd: dir })],
    });

    expect(runs[0]?.execution).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("rejects a cwd that escapes the project root", async () => {
    const dir = await tempDir();
    const { runs } = await executeCustomTools({ root: dir, tools: [tool({ cwd: ".." })] });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("escapes the project root");
  });

  it("kills a timed-out scanner and reports the typed code", async () => {
    const { dir, file } = await script("setTimeout(() => {}, 60_000);");
    const { runs } = await executeCustomTools({
      root: dir,
      tools: [nodeTool(file, dir, { timeoutMs: 100 })],
    });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("RVT_PROCESS_TIMEOUT");
  });

  it("never leaks a planted secret from SARIF text", async () => {
    const { dir, file } = await script(
      `process.stdout.write(${JSON.stringify(
        sarif([{ ...sarifResult, message: { text: "token=s3cr3t-value" } }]),
      )});`,
    );
    const { runs } = await executeCustomTools({
      root: dir,
      tools: [nodeTool(file, dir)],
      env: { ...process.env, RVT_PLANTED_TOKEN: "s3cr3t-value" },
    });

    expect(JSON.stringify(runs)).not.toContain("s3cr3t-value");
    expect(JSON.stringify(runs)).toContain("[REDACTED]");
  });
});
