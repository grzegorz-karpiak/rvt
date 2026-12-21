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
  it("reports a healthy monorepo with no failures", async () => {
    const { terminal, envelope } = await runBoth(["check", "--root", monorepo]);

    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain(
      `Checks: ${listRules().length - 3} passed, 4 skipped, 3 not applicable`,
    );
    // The only warnings are the profile-excluded tools: quick is built-ins only.
    expect(terminal.stdout).toContain('SKIPPED  tool:knip  not included in profile "quick"');
    expect(terminal.stdout).toContain('SKIPPED  tool:trivy  not included in profile "quick"');
    expect(terminal.stdout).toContain("Result: PASSED WITH WARNINGS");
    // No .env.example at the root and no engines.node: the environment rules
    // and RVT-CI-002 are honestly not applicable.
    expect(terminal.stdout).toContain(
      "NOT APPLICABLE  builtin:RVT-ENV-001  no .env.example at the project root",
    );
    expect(terminal.stdout).toContain(
      "NOT APPLICABLE  builtin:RVT-ENV-002  no .env.example at the project root",
    );

    expect(envelope.run).toMatchObject({
      profile: "quick",
      status: "passed_with_warnings",
      exitCode: 0,
    });
    const builtins = envelope.checks.filter((check) => check.kind === "builtin");
    expect(
      builtins.filter((check) => check.status === "not_applicable").map((check) => check.checkId),
    ).toEqual(["builtin:RVT-ENV-001", "builtin:RVT-ENV-002", "builtin:RVT-CI-002"]);
    expect(
      builtins.every((check) => check.status === "passed" || check.status === "not_applicable"),
    ).toBe(true);
    expect(envelope.checks.find((check) => check.checkId === "tool:knip")).toMatchObject({
      status: "skipped",
    });
    expect(envelope.checks.find((check) => check.checkId === "tool:trivy")).toMatchObject({
      status: "skipped",
    });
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
    // Every registry rule except the selected one, plus the profile-excluded tools.
    expect(terminal.stdout).toContain(`Checks: 1 passed, ${listRules().length + 3} skipped`);
    expect(terminal.stdout).toContain("SKIPPED  builtin:RVT-PKG-002  not selected by --rule");
    expect(terminal.stdout).toContain("SKIPPED  tool:knip");
    expect(terminal.stdout).toContain("SKIPPED  tool:trivy");
    expect(terminal.stdout).toContain("Result: PASSED WITH WARNINGS");

    // Excluded rules never disappear: every registry rule appears exactly once.
    expect(envelope.checks).toHaveLength(listRules().length + 4);
    const skipped = envelope.checks.filter(
      (check) => check.kind === "builtin" && check.status === "skipped",
    );
    expect(skipped).toHaveLength(listRules().length - 1);
    expect(skipped.every((check) => check.reason === "not selected by --rule")).toBe(true);
    expect(envelope.checks.find((check) => check.checkId === "tool:knip")).toMatchObject({
      status: "skipped",
    });
    expect(
      envelope.checks.some(
        (check) => check.checkId === "builtin:RVT-PKG-001" && check.status === "passed",
      ),
    ).toBe(true);
  });

  it("marks RVT-WS-001 not applicable without failing the run", async () => {
    const { terminal, envelope } = await runBoth(["check", "--root", basicTs]);

    expect(terminal.exitCode).toBe(0);
    expect(terminal.stderr).toBe("");
    expect(terminal.stdout).toContain("9 not applicable");
    expect(terminal.stdout).toContain(
      "NOT APPLICABLE  builtin:RVT-WS-001  no workspace declaration detected",
    );
    expect(terminal.stdout).toContain(
      "NOT APPLICABLE  builtin:RVT-DOCKER-001  no Dockerfile or Docker Compose file detected",
    );
    // The warning comes from the profile-excluded tool, not from not_applicable
    // (the policy itself is covered by the report-assembly unit tests).
    expect(terminal.stdout).toContain("Result: PASSED WITH WARNINGS");
    expect(terminal.stdout).toContain("SKIPPED  tool:knip");
    expect(terminal.stdout).toContain("SKIPPED  tool:trivy");

    expect(envelope.run).toMatchObject({ status: "passed_with_warnings", exitCode: 0 });
    expect(envelope.checks.find((check) => check.checkId === "builtin:RVT-WS-001")).toMatchObject({
      status: "not_applicable",
      reason: "no workspace declaration detected",
    });
    expect(envelope.summary.checks.byStatus.not_applicable).toBe(9);
    expect(envelope.summary.checks.byStatus.skipped).toBe(4);
  });

  it("records the selected profile in terminal and JSON output", async () => {
    const json = await run(["check", "--root", basicTs, "--profile", "ci", "--format", "json"]);
    expect(json.exitCode).toBe(0);
    const envelope = parseEnvelope(json.stdout);
    expect(envelope.run.profile).toBe("ci");
    // Every rule plus the tool checks the ci profile includes.
    expect(envelope.checks).toHaveLength(listRules().length + 4);
    expect(envelope.checks.find((check) => check.checkId === "tool:knip")).toBeDefined();
    expect(envelope.checks.find((check) => check.checkId === "tool:trivy")).toBeDefined();

    const terminal = await run(["check", "--root", basicTs, "--profile", "release"]);
    expect(terminal.stdout).toContain("profile=release");
  });
});
