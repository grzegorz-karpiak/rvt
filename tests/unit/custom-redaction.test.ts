import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { runCheck } from "../../src/cli/commands/check.js";
import type { ResultEnvelope } from "../../src/core/result/envelope.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fakeScript = path.join(repoRoot, "fixtures/tools/fake-custom.mjs");
const PLANTED_SECRET = "fixture-secret-value";

const created: string[] = [];

afterAll(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

interface Captured {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Writes a temporary project with one custom check per mode and runs
 * `rvt check` in-process, capturing both streams.
 */
async function run(
  modes: string[],
  format: "terminal" | "json",
): Promise<Captured & { report?: ResultEnvelope }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-custom-redaction-"));
  created.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "custom-redaction-fixture", version: "1.0.0", private: true })}\n`,
    "utf8",
  );
  await copyFile(fakeScript, path.join(root, "fake-custom.mjs"));
  const config = {
    version: 1,
    check: { profile: "ci" },
    tools: { knip: { enabled: "disabled" }, trivy: { enabled: "disabled" } },
    customChecks: modes.map((mode) => ({
      id: mode,
      command: { command: process.execPath, args: ["fake-custom.mjs", mode] },
      ...(mode === "env-echo" || mode === "json"
        ? { env: { set: { RVT_PLANTED_SECRET: PLANTED_SECRET } } }
        : {}),
      ...(mode === "json" ? { output: "rvt-json" } : {}),
    })),
  };
  await writeFile(
    path.join(root, "rvt.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );

  let stdout = "";
  let stderr = "";
  const exitCode = await runCheck(
    {
      root,
      format,
      color: false,
      // Only the custom checks under test: built-in rules stay out of the verdict.
      rules: modes.map((mode) => `custom:${mode}`),
      ignore: [],
      noConfig: false,
      noCustom: false,
      safeMode: false,
      rvtVersion: "0.1.0",
    },
    {
      stdout: {
        write: (chunk: string) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk: string) => {
          stderr += chunk;
        },
      },
    },
  );

  if (format === "json") {
    return { stdout, stderr, exitCode, report: JSON.parse(stdout) as ResultEnvelope };
  }
  return { stdout, stderr, exitCode };
}

describe("custom check redaction", () => {
  it("keeps a planted stderr secret out of the JSON report", async () => {
    const result = await run(["env-echo"], "json");

    expect(result.exitCode).toBe(1);
    expect(result.stdout).not.toContain(PLANTED_SECRET);
    expect(result.stderr).not.toContain(PLANTED_SECRET);
    const execution = result.report?.checks.find((entry) => entry.checkId === "custom:env-echo");
    expect(execution?.status).toBe("failed");
    expect(execution?.findings[0]?.message).toContain("[REDACTED]");
  });

  it("keeps a planted stderr secret out of the terminal report", async () => {
    const result = await run(["env-echo"], "terminal");

    expect(result.exitCode).toBe(1);
    expect(result.stdout).not.toContain(PLANTED_SECRET);
    expect(result.stdout).toContain("[REDACTED]");
    expect(result.stderr).not.toContain(PLANTED_SECRET);
  });

  it("keeps a payload secret out of the JSON report", async () => {
    const result = await run(["json"], "json");

    expect(result.stdout).not.toContain(PLANTED_SECRET);
    expect(result.stderr).not.toContain(PLANTED_SECRET);
    const execution = result.report?.checks.find((entry) => entry.checkId === "custom:json");
    expect(execution?.status).toBe("failed");
    expect(execution?.findings[0]?.ruleId).toBe("custom:json:no-debug");
    expect(execution?.findings[0]?.message).toContain("[REDACTED]");
  });

  it("bounds a huge stdout to an error instead of copying it into the report", async () => {
    const result = await run(["huge"], "json");

    expect(result.report?.run.status).toBe("passed_with_warnings");
    const execution = result.report?.checks.find((entry) => entry.checkId === "custom:huge");
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("RVT_OUTPUT_LIMIT");
    // The report cannot grow with the child output.
    expect(result.stdout.length).toBeLessThan(100_000);
  });
});
