import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { listRules } from "../../src/core/registry/registry.js";
import { type ResultEnvelope, validateResultEnvelope } from "../../src/core/result/envelope.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

const basicTs = path.join(repoRoot, "fixtures", "basic-ts");
const monorepo = path.join(repoRoot, "fixtures", "monorepo-pnpm");
const pkgInvalid = path.join(repoRoot, "fixtures", "pkg-invalid");

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(args: string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: repoRoot,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      exitCode: typeof failure.code === "number" ? failure.code : -1,
    };
  }
}

/** Parses stdout as one JSON document and proves it satisfies the result contract. */
function parseEnvelope(stdout: string): ResultEnvelope {
  const parsed: unknown = JSON.parse(stdout);
  expect(validateResultEnvelope(parsed)).toEqual([]);
  return parsed as ResultEnvelope;
}

/** Runs the same arguments twice: the human report and the machine document. */
async function runBoth(args: string[]): Promise<{ terminal: RunResult; envelope: ResultEnvelope }> {
  const terminal = await run(args);
  const json = await run([...args, "--format", "json"]);
  expect(json.stderr).toBe("");
  return { terminal, envelope: parseEnvelope(json.stdout) };
}

describe("rvt check statuses", () => {
  it("reports an all-passed run for a healthy monorepo", async () => {
    const { terminal, envelope } = await runBoth(["check", "--root", monorepo]);

    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain(`Checks: ${listRules().length} passed`);
    expect(terminal.stdout).toContain("Result: PASSED");
    expect(terminal.stdout).not.toContain("SKIPPED");
    expect(terminal.stdout).not.toContain("NOT APPLICABLE");

    expect(envelope.run).toMatchObject({ profile: "quick", status: "passed", exitCode: 0 });
    expect(envelope.checks.every((check) => check.status === "passed")).toBe(true);
  });

  it("renders a failed check with its findings as a warning below the threshold", async () => {
    const { terminal, envelope } = await runBoth(["check", "--root", pkgInvalid]);

    // RVT-PKG-001 findings are medium, below the default high threshold.
    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain("1 failed");
    expect(terminal.stdout).toContain("Result: PASSED WITH WARNINGS");

    const failed = envelope.checks.filter((check) => check.status === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((check) => check.findings.length > 0)).toBe(true);
    expect(envelope.run.status).toBe("passed_with_warnings");
  });

  it("keeps rules excluded by --rule as skipped with a reason", async () => {
    const { terminal, envelope } = await runBoth([
      "check",
      "--root",
      basicTs,
      "--rule",
      "RVT-PKG-001",
    ]);

    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain("1 passed");
    expect(terminal.stdout).toContain(`${listRules().length - 1} skipped`);
    expect(terminal.stdout).toContain("SKIPPED  builtin:RVT-PKG-002  not selected by --rule");
    expect(terminal.stdout).toContain("Result: PASSED WITH WARNINGS");

    // Excluded rules never disappear: every registry rule appears exactly once.
    expect(envelope.checks).toHaveLength(listRules().length);
    const skipped = envelope.checks.filter((check) => check.status === "skipped");
    expect(skipped).toHaveLength(listRules().length - 1);
    expect(skipped.every((check) => check.reason === "not selected by --rule")).toBe(true);
    expect(
      envelope.checks.some(
        (check) => check.checkId === "builtin:RVT-PKG-001" && check.status === "passed",
      ),
    ).toBe(true);
  });

  it("marks RVT-WS-001 not applicable without turning the run into a warning", async () => {
    const { terminal, envelope } = await runBoth(["check", "--root", basicTs]);

    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain("1 not applicable");
    expect(terminal.stdout).toContain(
      "NOT APPLICABLE  builtin:RVT-WS-001  no workspace declaration detected",
    );
    expect(terminal.stdout).toContain("Result: PASSED");
    expect(terminal.stdout).not.toContain("PASSED WITH WARNINGS");

    expect(envelope.run).toMatchObject({ status: "passed", exitCode: 0 });
    expect(envelope.checks.find((check) => check.checkId === "builtin:RVT-WS-001")).toMatchObject({
      status: "not_applicable",
      reason: "no workspace declaration detected",
    });
    expect(envelope.summary.checks.byStatus.not_applicable).toBe(1);
  });

  it("records the selected profile in terminal and JSON output", async () => {
    const json = await run(["check", "--root", basicTs, "--profile", "ci", "--format", "json"]);
    expect(json.exitCode).toBe(0);
    const envelope = parseEnvelope(json.stdout);
    expect(envelope.run.profile).toBe("ci");
    expect(envelope.checks).toHaveLength(listRules().length);

    const terminal = await run(["check", "--root", basicTs, "--profile", "release"]);
    expect(terminal.stdout).toContain("profile=release");
  });
});
