import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import type { ToolReport } from "../../src/core/registry/tools.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const isWindows = process.platform === "win32";

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(args: string[], env?: NodeJS.ProcessEnv): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: repoRoot,
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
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

const created: string[] = [];

/** Writes a temporary project; the shared fixtures are never mutated. */
async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "rvt-tools-e2e-"));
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

type FakeToolName = "knip" | "trivy" | "actionlint" | "zizmor";

const FAKE_VERSIONS: Record<FakeToolName, string> = {
  knip: "5.0.0",
  trivy: "0.77.0",
  actionlint: "1.7.7",
  zizmor: "1.15.0",
};

/** Writes an executable fake tool and returns its directory. */
async function fakeTool(
  directory: string,
  name: FakeToolName = "knip",
  options: { version?: string; exitCode?: number } = {},
): Promise<string> {
  const { version = FAKE_VERSIONS[name], exitCode = 0 } = options;
  await mkdir(directory, { recursive: true });
  if (isWindows) {
    await writeFile(
      path.join(directory, `${name}.cmd`),
      `@echo off\r\necho ${version}\r\nexit /b ${exitCode}\r\n`,
      "utf8",
    );
  } else {
    const file = path.join(directory, name);
    await writeFile(file, `#!/bin/sh\necho "${version}"\nexit ${exitCode}\n`, "utf8");
    await chmod(file, 0o755);
  }
  return directory;
}

async function writeConfig(root: string, config: unknown): Promise<void> {
  await writeFile(
    path.join(root, "rvt.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );
}

function at<T>(items: readonly T[], index = 0): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected at least ${index + 1} items`);
  }
  return item;
}

function parseReports(stdout: string): ToolReport[] {
  return JSON.parse(stdout) as ToolReport[];
}

afterAll(async () => {
  await Promise.all(created.map((root) => rm(root, { recursive: true, force: true })));
});

describe("rvt tools", () => {
  it("lists a configured tool with path, version, range and profiles", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });
    await fakeTool(path.join(root, "bin"));

    const result = await run(["tools", "list", "--root", root, "--color", "never"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Knip");
    expect(result.stdout).toContain("activation=auto");
    expect(result.stdout).toContain("status=available");
    expect(result.stdout).toContain("version=5.0.0");
    expect(result.stdout).toContain("supported=>=5");
    expect(result.stdout).toContain("profiles=ci, release");
    expect(result.stdout).toContain("docs/tools/knip.md");
  });

  it("emits one bare JSON document with the contract keys", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });
    await fakeTool(path.join(root, "bin"));

    const result = await run(["tools", "list", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const report = at(parseReports(result.stdout));
    expect(Object.keys(report).sort()).toEqual(
      [
        "activation",
        "displayName",
        "documentationPath",
        "id",
        "path",
        "profiles",
        "status",
        "supportedRange",
        "version",
      ].sort(),
    );
    expect(report.id).toBe("knip");
    expect(report.status).toBe("available");
    expect(report.version).toBe("5.0.0");
    const expectedPath = path.join(root, "bin", isWindows ? "knip.cmd" : "knip");
    expect(report.path?.toLowerCase()).toBe(expectedPath.toLowerCase());
  });

  it("reports a missing tool and exits 2 only when it is required", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });

    const auto = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(auto.exitCode).toBe(0);
    expect(auto.stdout).toContain("status=unavailable");
    expect(auto.stdout).toContain("not found");

    await writeConfig(root, {
      version: 1,
      tools: { knip: { enabled: "required", path: "bin/knip" } },
    });
    const required = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(required.exitCode).toBe(2);
    expect(required.stdout).toContain("status=unavailable");
  });

  it("marks a disabled tool as skipped, never as a pass", async () => {
    const root = await project({
      "rvt.config.json": {
        version: 1,
        tools: {
          knip: { enabled: "disabled" },
          trivy: { enabled: "disabled" },
          actionlint: { enabled: "disabled" },
          zizmor: { enabled: "disabled" },
        },
      },
    });

    const result = await run(["tools", "check", "--root", root, "--color", "never"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("activation=disabled");
    expect(result.stdout).toContain("status=skipped");
    expect(result.stdout).not.toContain("status=available");
  });

  it("reports an unsupported version and exits 2 only when it is required", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });
    await fakeTool(path.join(root, "bin"), "knip", { version: "4.9.0" });

    const auto = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(auto.exitCode).toBe(0);
    expect(auto.stdout).toContain("status=unsupported");
    expect(auto.stdout).toContain("outside the supported range");

    await writeConfig(root, {
      version: 1,
      tools: { knip: { enabled: "required", path: "bin/knip" } },
    });
    const required = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(required.exitCode).toBe(2);
  });

  it("treats a failing version probe as unavailable", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });
    await fakeTool(path.join(root, "bin"), "knip", { exitCode: 3 });

    const result = await run(["tools", "list", "--root", root, "--color", "never"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("status=unavailable");
    expect(result.stdout).toContain("exited with code 3");
  });

  it("discovers the executable on PATH when no path is configured", async () => {
    const root = await project({});
    const toolDir = await fakeTool(path.join(root, "tool-bin"));
    await fakeTool(toolDir, "trivy");
    const env = { PATH: `${toolDir}${path.delimiter}${process.env.PATH ?? ""}` };

    const result = await run(
      ["tools", "list", "--root", root, "--no-config", "--color", "never"],
      env,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("status=available");
    expect(result.stdout).toContain("version=5.0.0");
  });

  it("lists every registered tool in registry order", async () => {
    const root = await project({
      "rvt.config.json": {
        version: 1,
        tools: {
          knip: { path: "bin/knip" },
          trivy: { path: "bin/trivy" },
          actionlint: { path: "bin/actionlint" },
          zizmor: { path: "bin/zizmor" },
        },
      },
    });
    const binDir = path.join(root, "bin");
    await fakeTool(binDir);
    await fakeTool(binDir, "trivy");
    await fakeTool(binDir, "actionlint");
    await fakeTool(binDir, "zizmor");

    const result = await run(["tools", "list", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const reports = parseReports(result.stdout);
    expect(reports.map((report) => report.id)).toEqual(["knip", "trivy", "actionlint", "zizmor"]);
    const trivy = at(reports, 1);
    expect(trivy.displayName).toBe("Trivy");
    expect(trivy.activation).toBe("auto");
    expect(trivy.status).toBe("available");
    expect(trivy.version).toBe("0.77.0");
    expect(trivy.supportedRange).toBe(">=0.77 <1");
    expect(trivy.profiles).toEqual(["ci", "release"]);
    expect(trivy.documentationPath).toBe("docs/tools/trivy.md");
    expect(trivy.path?.toLowerCase()).toBe(
      path.join(binDir, isWindows ? "trivy.cmd" : "trivy").toLowerCase(),
    );
    const actionlint = at(reports, 2);
    expect(actionlint).toMatchObject({
      id: "actionlint",
      displayName: "actionlint",
      activation: "auto",
      status: "available",
      version: "1.7.7",
      supportedRange: ">=1 <2",
      profiles: ["ci", "release"],
      documentationPath: "docs/tools/actionlint.md",
    });
    expect(actionlint.path?.toLowerCase()).toBe(
      path.join(binDir, isWindows ? "actionlint.cmd" : "actionlint").toLowerCase(),
    );
    const zizmor = at(reports, 3);
    expect(zizmor).toMatchObject({
      id: "zizmor",
      displayName: "zizmor",
      activation: "auto",
      status: "available",
      version: "1.15.0",
      supportedRange: ">=1 <2",
      profiles: ["ci", "release"],
      documentationPath: "docs/tools/zizmor.md",
    });
    expect(zizmor.path?.toLowerCase()).toBe(
      path.join(binDir, isWindows ? "zizmor.cmd" : "zizmor").toLowerCase(),
    );
  });

  it("reports trivy as unavailable with a hint when the binary is missing", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { trivy: { path: "bin/trivy" } } },
    });

    const auto = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(auto.exitCode).toBe(0);
    expect(auto.stdout).toContain("Trivy");
    expect(auto.stdout).toContain("status=unavailable");
    expect(auto.stdout).toContain("tools.trivy.path");

    await writeConfig(root, {
      version: 1,
      tools: { trivy: { enabled: "required", path: "bin/trivy" } },
    });
    const required = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(required.exitCode).toBe(2);
  });

  it("reports trivy outside the supported range and exits 2 only when it is required", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { trivy: { path: "bin/trivy" } } },
    });
    await fakeTool(path.join(root, "bin"), "trivy", { version: "0.49.0" });

    const auto = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(auto.exitCode).toBe(0);
    expect(auto.stdout).toContain("status=unsupported");
    expect(auto.stdout).toContain(">=0.77 <1");

    await writeConfig(root, {
      version: 1,
      tools: { trivy: { enabled: "required", path: "bin/trivy" } },
    });
    const required = await run(["tools", "check", "--root", root, "--color", "never"]);
    expect(required.exitCode).toBe(2);
  });

  it("marks a disabled trivy as skipped in the JSON report", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { trivy: { enabled: "disabled" } } },
    });

    const result = await run(["tools", "check", "--root", root, "--format", "json"]);

    expect(result.exitCode).toBe(0);
    const trivy = at(parseReports(result.stdout), 1);
    expect(trivy.activation).toBe("disabled");
    expect(trivy.status).toBe("skipped");
  });

  it("refuses the SARIF format instead of printing a different report", async () => {
    const root = await project({});

    const result = await run(["tools", "list", "--root", root, "--format", "sarif"]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--format sarif is not available yet");
  });

  it("writes the JSON report atomically to --output", async () => {
    const root = await project({
      "rvt.config.json": { version: 1, tools: { knip: { path: "bin/knip" } } },
    });
    await fakeTool(path.join(root, "bin"));
    const output = path.join(root, "tools.json");

    const result = await run([
      "tools",
      "list",
      "--root",
      root,
      "--format",
      "json",
      "--output",
      output,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Report written to ${output}`);
    const reports = parseReports(await readFile(output, "utf8"));
    expect(at(reports).status).toBe("available");
  });

  it("fails with exit 2 on an invalid config instead of using defaults", async () => {
    const root = await project({ "rvt.config.json": "{ not json" });

    const result = await run(["tools", "list", "--root", root]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("invalid configuration");
  });
});
