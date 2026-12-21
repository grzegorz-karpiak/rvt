import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EffectiveCustomCheck } from "../../src/core/config/defaults.js";
import { customInvocation, executeCustomChecks } from "../../src/core/registry/custom.js";

const created: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rvt-custom-"));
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

function check(overrides: Partial<EffectiveCustomCheck> = {}): EffectiveCustomCheck {
  return {
    id: "probe",
    checkId: "custom:probe",
    enabled: true,
    profiles: ["ci", "release"],
    command: { command: process.execPath, args: [] },
    packageScript: null,
    cwd: ".",
    env: { mode: "inherit", allow: [], set: {} },
    timeoutMs: 5_000,
    output: "exit-code",
    severity: "high",
    ...overrides,
  };
}

/** A check that runs `file` with the current Node executable. */
function nodeCheck(
  file: string,
  dir: string,
  overrides: Partial<EffectiveCustomCheck> = {},
): EffectiveCustomCheck {
  return check({
    command: { command: process.execPath, args: [file] },
    cwd: dir,
    ...overrides,
  });
}

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("executeCustomChecks", () => {
  it("passes an exit-code check that exits 0", async () => {
    const { dir, file } = await script("process.exitCode = 0;");
    const { runs, interrupted } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir)],
    });

    expect(interrupted).toBe(false);
    expect(runs[0]?.execution).toMatchObject({
      checkId: "custom:probe",
      kind: "custom",
      status: "passed",
      findings: [],
    });
    expect(runs[0]?.execution.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("fails an exit-code check with one finding and the exit code", async () => {
    const { dir, file } = await script('process.stderr.write("boom"); process.exitCode = 3;');
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir, { severity: "medium" })],
    });

    const execution = runs[0]?.execution;
    expect(execution?.status).toBe("failed");
    expect(execution?.findings).toHaveLength(1);
    expect(execution?.findings[0]).toMatchObject({
      ruleId: "custom:probe",
      source: { type: "custom", id: "custom:probe" },
      severity: "medium",
      evidence: { exitCode: 3 },
    });
    expect(execution?.findings[0]?.message).toContain("boom");
  });

  it("never leaks a planted secret from stderr into the failure message", async () => {
    const { dir, file } = await script(
      'process.stderr.write("token=" + process.env.RVT_PLANTED_TOKEN); process.exitCode = 1;',
    );
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir)],
      env: { ...process.env, RVT_PLANTED_TOKEN: "s3cr3t-value" },
    });

    expect(JSON.stringify(runs)).not.toContain("s3cr3t-value");
  });

  it("turns a valid rvt-json payload into normalized findings", async () => {
    const payload = JSON.stringify({
      findings: [
        {
          ruleId: "no-debug",
          severity: "low",
          title: "Debug statement",
          message: "Remove it.",
          location: { file: "src/a.ts", line: 4 },
        },
      ],
    });
    const { dir, file } = await script(`process.stdout.write(${JSON.stringify(payload)});`);
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir, { output: "rvt-json" })],
    });

    const execution = runs[0]?.execution;
    expect(execution?.status).toBe("failed");
    expect(execution?.findings[0]).toMatchObject({
      ruleId: "custom:probe:no-debug",
      source: { type: "custom", id: "custom:probe" },
      category: "custom",
      location: { file: "src/a.ts", line: 4 },
    });
  });

  it("passes an rvt-json check with an empty payload and exit 0", async () => {
    const { dir, file } = await script("process.stdout.write('{\"findings\":[]}');");
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir, { output: "rvt-json" })],
    });

    expect(runs[0]?.execution.status).toBe("passed");
  });

  it("reports invalid rvt-json as an error, never an empty pass", async () => {
    const { dir, file } = await script('process.stdout.write("not json"); process.exitCode = 0;');
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir, { output: "rvt-json" })],
    });

    const execution = runs[0]?.execution;
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("RVT_PARSE_ERROR");
    expect(execution?.findings).toEqual([]);
  });

  it("redacts ambient secrets from an rvt-json payload", async () => {
    const payload = JSON.stringify({
      findings: [
        {
          ruleId: "leak",
          severity: "high",
          title: "token",
          message: "value s3cr3t-value",
        },
      ],
    });
    const { dir, file } = await script(`process.stdout.write(${JSON.stringify(payload)});`);
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir, { output: "rvt-json" })],
      env: { ...process.env, RVT_PLANTED_TOKEN: "s3cr3t-value" },
    });

    expect(JSON.stringify(runs)).not.toContain("s3cr3t-value");
    expect(JSON.stringify(runs)).toContain("[REDACTED]");
  });

  it("kills a timed-out check, reports an error and keeps going", async () => {
    const { dir, file } = await script("setTimeout(() => {}, 60_000);");
    const started = Date.now();
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [
        nodeCheck(file, dir, { timeoutMs: 100 }),
        nodeCheck(file, dir, {
          checkId: "custom:second",
          command: { command: process.execPath, args: ["-e", "process.exit(0)"] },
        }),
      ],
    });

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("RVT_PROCESS_TIMEOUT");
    expect(runs[1]?.execution.status).toBe("passed");
  });

  it("reports a disabled check as skipped", async () => {
    const { dir } = await script("");
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [check({ enabled: false, cwd: dir })],
    });

    expect(runs[0]?.execution).toMatchObject({
      status: "skipped",
      reason: "disabled by configuration",
    });
  });

  it("rejects a cwd that escapes the project root", async () => {
    const { dir } = await script("");
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [check({ cwd: ".." })],
    });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("escapes the project root");
  });

  it("runs in the configured cwd", async () => {
    const dir = await tempDir();
    const nested = path.join(dir, "packages", "app");
    await mkdir(nested, { recursive: true });
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [
        check({
          cwd: "packages/app",
          command: {
            command: process.execPath,
            args: ["-e", "process.stdout.write(process.cwd())"],
          },
        }),
      ],
    });

    expect(runs[0]?.execution.status).toBe("passed");
  });

  it("forwards only allowed names in allowlist mode", async () => {
    const { dir, file } = await script(envProbe(["RVT_ALLOWED", "RVT_HIDDEN", "RVT_SET"]));
    const observed = await observedEnv(dir, file, {
      mode: "allowlist",
      allow: ["RVT_ALLOWED"],
      set: { RVT_SET: "explicit" },
    });

    expect(observed).toEqual({ RVT_ALLOWED: "yes", RVT_HIDDEN: null, RVT_SET: "explicit" });
  });

  it("inherits the environment in inherit mode", async () => {
    const { dir, file } = await script(envProbe(["RVT_HIDDEN"]));
    const observed = await observedEnv(dir, file, { mode: "inherit", allow: [], set: {} });

    expect(observed).toEqual({ RVT_HIDDEN: "visible" });
  });

  it("reports an output-limit overflow as an error", async () => {
    const { dir, file } = await script(
      'const chunk = "x".repeat(1024 * 1024); for (let i = 0; i < 10; i++) process.stdout.write(chunk);',
    );
    const { runs } = await executeCustomChecks({
      root: dir,
      checks: [nodeCheck(file, dir)],
    });

    expect(runs[0]?.execution.status).toBe("error");
    expect(runs[0]?.execution.reason).toContain("RVT_OUTPUT_LIMIT");
  });
});

/** A script that reports the listed env names as a valid rvt-json finding message. */
function envProbe(names: string[]): string {
  return `process.stdout.write(JSON.stringify({ findings: [{ ruleId: "env", severity: "info", title: "env", message: JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((name) => [name, process.env[name] ?? null]))) }] }));`;
}

/** Runs one rvt-json check and returns the env map its finding reported. */
async function observedEnv(
  dir: string,
  file: string,
  env: EffectiveCustomCheck["env"],
): Promise<Record<string, string | null>> {
  const { runs } = await executeCustomChecks({
    root: dir,
    checks: [nodeCheck(file, dir, { env, output: "rvt-json" })],
    env: { ...process.env, RVT_ALLOWED: "yes", RVT_HIDDEN: "visible" },
  });
  const message = runs[0]?.execution.findings[0]?.message ?? "{}";
  return JSON.parse(message) as Record<string, string | null>;
}

describe("customInvocation", () => {
  it("uses the literal command and arguments", () => {
    expect(
      customInvocation(check({ command: { command: "node", args: ["lint.mjs", "--fix"] } })),
    ).toEqual({ command: "node", args: ["lint.mjs", "--fix"] });
  });

  it("delegates a package script to the package manager", () => {
    expect(customInvocation(check({ command: null, packageScript: "db:check" }), "pnpm")).toEqual({
      command: "pnpm",
      args: ["run", "db:check"],
    });
  });
});
