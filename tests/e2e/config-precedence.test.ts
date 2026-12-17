import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");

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

interface ConfigCheck {
  checkId: string;
  status: string;
  reason?: string;
}

interface Envelope {
  run: {
    profile: string;
    failOn?: string;
    config: { path: string | null; source: string; hash: string | null };
    exitCode: number;
    status: string;
  };
  checks: ConfigCheck[];
  findings: Array<{ ruleId: string; severity: string }>;
}

function parseEnvelope(stdout: string): Envelope {
  return JSON.parse(stdout) as Envelope;
}

function checkById(envelope: Envelope, ruleId: string): ConfigCheck | undefined {
  return envelope.checks.find((check) => check.checkId === `builtin:${ruleId}`);
}

const validManifest = { name: "config-fixture", version: "1.0.0", private: true };
const manifestWithFinding = { name: "config-fixture", version: "not-semver" };

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-config-e2e-"));
  created.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
      "utf8",
    );
  }
  return root;
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("config precedence", () => {
  it("keeps zero-config operation when no config file exists", async () => {
    const root = await project({ "package.json": validManifest });
    const result = await run(["check", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.profile).toBe("quick");
    expect(envelope.run.config).toEqual({ path: null, source: "defaults", hash: null });
  });

  it("reads the project config and records its provenance", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1, check: { profile: "ci", failOn: "low" } },
    });
    const result = await run(["check", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.profile).toBe("ci");
    expect(envelope.run.failOn).toBe("low");
    expect(envelope.run.config).toEqual({
      path: path.join(root, "rvt.config.json"),
      source: "project",
      hash: null,
    });
  });

  it("lets --config win over the default project file", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1, check: { profile: "quick" } },
      "configs/strict.json": { version: 1, check: { profile: "release", failOn: "info" } },
    });
    const result = await run([
      "check",
      "--root",
      root,
      "--config",
      "configs/strict.json",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(0);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.profile).toBe("release");
    expect(envelope.run.failOn).toBe("info");
    expect(envelope.run.config).toEqual({
      path: path.join(root, "configs", "strict.json"),
      source: "explicit",
      hash: null,
    });
  });

  it("ignores the project config with --no-config", async () => {
    const root = await project({
      "package.json": manifestWithFinding,
      "rvt.config.json": {
        version: 1,
        check: { profile: "ci", rules: { "RVT-PKG-001": { enabled: false } } },
      },
    });
    const result = await run(["check", "--root", root, "--no-config", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.profile).toBe("quick");
    expect(envelope.run.config.source).toBe("defaults");
    expect(checkById(envelope, "RVT-PKG-001")?.status).toBe("failed");
  });

  it("rejects --config together with --no-config as a usage error", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1 },
    });
    const result = await run([
      "check",
      "--root",
      root,
      "--config",
      "rvt.config.json",
      "--no-config",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("mutually exclusive");
  });

  it("reports an unknown rule id with a JSON pointer and a hint", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1, check: { rules: { "RVT-NOPE-999": { enabled: false } } } },
    });
    const result = await run(["check", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("rvt.config.json#/check/rules/RVT-NOPE-999");
    expect(result.stderr).toContain("hint:");
  });

  it("reports an unknown config key with a JSON pointer", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1, check: { nope: true } },
    });
    const result = await run(["check", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("rvt.config.json#/check");
    expect(result.stderr).toContain("hint:");
  });

  it("reports a rule disabled in config as skipped, unless --rule names it", async () => {
    const root = await project({
      "package.json": manifestWithFinding,
      "rvt.config.json": { version: 1, check: { rules: { "RVT-PKG-001": { enabled: false } } } },
    });

    const disabled = await run(["check", "--root", root, "--format", "json"]);
    expect(disabled.exitCode).toBe(0);
    expect(checkById(parseEnvelope(disabled.stdout), "RVT-PKG-001")).toMatchObject({
      status: "skipped",
      reason: "disabled by config",
    });

    const terminal = await run(["check", "--root", root, "--color", "never"]);
    expect(terminal.stdout).toContain("disabled by config");

    const forced = await run([
      "check",
      "--root",
      root,
      "--rule",
      "RVT-PKG-001",
      "--format",
      "json",
    ]);
    expect(checkById(parseEnvelope(forced.stdout), "RVT-PKG-001")?.status).toBe("failed");
  });

  it("applies a configured severity override before policy", async () => {
    const root = await project({
      "package.json": manifestWithFinding,
      "rvt.config.json": {
        version: 1,
        check: { rules: { "RVT-PKG-001": { severity: "critical" } } },
      },
    });
    const result = await run(["check", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(1);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.status).toBe("blocked");
    expect(envelope.findings).toContainEqual(
      expect.objectContaining({ ruleId: "RVT-PKG-001", severity: "critical" }),
    );
  });

  it("lets explicit --profile and --fail-on win over the config", async () => {
    const root = await project({
      "package.json": validManifest,
      "rvt.config.json": { version: 1, check: { profile: "ci", failOn: "low" } },
    });
    const result = await run([
      "check",
      "--root",
      root,
      "--profile",
      "quick",
      "--fail-on",
      "high",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(0);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.run.profile).toBe("quick");
    expect(envelope.run.failOn).toBe("high");
  });

  it("unions config ignore.paths with --ignore for stack discovery", async () => {
    const root = await project({
      "package.json": { name: "mono", private: true, workspaces: ["apps/*"] },
      "apps/web/package.json": { name: "web", private: true },
      "apps/api/package.json": { name: "api", private: true },
      "rvt.config.json": { version: 1, ignore: { paths: ["apps/web"] } },
    });

    const configOnly = await run(["stack", "--root", root, "--format", "json"]);
    expect(configOnly.exitCode).toBe(0);
    let workspacePaths = workspaceIds(configOnly.stdout);
    expect(workspacePaths).not.toContain("apps/web");
    expect(workspacePaths).toContain("apps/api");

    const unioned = await run([
      "stack",
      "--root",
      root,
      "--ignore",
      "apps/api",
      "--format",
      "json",
    ]);
    workspacePaths = workspaceIds(unioned.stdout);
    expect(workspacePaths).not.toContain("apps/web");
    expect(workspacePaths).not.toContain("apps/api");

    const noConfig = await run(["stack", "--root", root, "--no-config", "--format", "json"]);
    workspacePaths = workspaceIds(noConfig.stdout);
    expect(workspacePaths).toContain("apps/web");
    expect(workspacePaths).toContain("apps/api");
  });
});

function workspaceIds(stdout: string): string[] {
  const stack = JSON.parse(stdout) as { workspaces: Array<{ id: string }> };
  return stack.workspaces.map((workspace) => workspace.id);
}
