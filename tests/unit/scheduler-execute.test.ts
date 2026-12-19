import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { knipAdapter } from "../../src/adapters/knip/index.js";
import { trivyAdapter } from "../../src/adapters/trivy/index.js";
import { defaultConfig } from "../../src/core/config/defaults.js";
import { executeTools } from "../../src/core/scheduler/execute.js";
import type { StackModel } from "../../src/core/stack/model.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const isWindows = process.platform === "win32";

const created: string[] = [];

afterEach(async () => {
  for (const directory of created.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rvt-scheduler-"));
  created.push(directory);
  return directory;
}

const STACK: StackModel = {
  root: "/repo",
  languages: [{ name: "typescript", evidence: [] }],
  packageManagers: [],
  workspaces: [{ id: ".", path: ".", kind: "root" }],
  applications: [],
  infrastructure: { dockerfiles: [], composeFiles: [], githubWorkflows: [] },
  ambiguity: [],
};

type FakeMode = "report" | "empty" | "malformed" | "crash" | "hang";

/**
 * Writes an executable fake Knip into `<root>/bin` and returns the root-relative
 * path. The shim is a shell script on POSIX and a .cmd wrapper on Windows, so
 * PATH/PATHEXT resolution is exercised exactly like a real install.
 */
async function fakeKnip(root: string, mode: FakeMode, version = "6.0.0"): Promise<void> {
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  const report = await readFile(path.join(repoRoot, "fixtures/tools/knip/report.json"), "utf8");

  const script = `const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(${JSON.stringify(version)});
  process.exit(0);
}
if (mode === "empty") {
  process.stdout.write('{"issues":[],"suppressed":[]}\\n');
  process.exit(0);
}
if (mode === "malformed") {
  process.stdout.write('{"issues": [');
  process.exit(1);
}
if (mode === "crash") {
  process.stderr.write(${JSON.stringify("knip: configuration could not be loaded\n")});
  process.exit(2);
}
if (mode === "hang") {
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(${JSON.stringify(report)});
  process.exit(1);
}
`;
  await writeFile(path.join(bin, "knip.mjs"), script, "utf8");

  if (isWindows) {
    await writeFile(
      path.join(bin, "knip.cmd"),
      `@echo off\r\n"${process.execPath}" "%~dp0knip.mjs" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(bin, "knip");
    await writeFile(
      shim,
      `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/knip.mjs" "$@"\n`,
      "utf8",
    );
    await chmod(shim, 0o755);
  }
}

function config() {
  const effective = defaultConfig();
  effective.tools.knip.path = "bin/knip";
  return effective;
}

function stackWithoutLanguages(): StackModel {
  const stack: StackModel = { ...STACK };
  delete (stack as { languages?: StackModel["languages"] }).languages;
  return stack;
}

describe("executeTools", () => {
  it("runs the adapter once and turns its findings into a failed tool check", async () => {
    const root = await tempDir();
    await fakeKnip(root, "report");
    const result = await executeTools({
      root,
      stack: STACK,
      config: config(),
      adapters: [knipAdapter],
    });

    expect(result.runs).toHaveLength(1);
    const execution = result.runs[0]?.execution;
    expect(execution?.checkId).toBe("tool:knip");
    expect(execution?.kind).toBe("tool");
    expect(execution?.status).toBe("failed");
    expect((execution?.findings ?? []).length).toBeGreaterThan(0);
    expect(execution?.tool).toEqual({ name: "knip", version: "6.0.0" });
    expect(execution?.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.requiredChecks).toEqual([]);
    expect(result.interrupted).toBe(false);
  });

  it("passes when Knip reports no issues", async () => {
    const root = await tempDir();
    await fakeKnip(root, "empty");
    const result = await executeTools({
      root,
      stack: STACK,
      config: config(),
      adapters: [knipAdapter],
    });

    expect(result.runs[0]?.execution.status).toBe("passed");
    expect(result.runs[0]?.execution.findings).toEqual([]);
  });

  it("reports a missing optional tool as unavailable, never as passed", async () => {
    const root = await tempDir();
    const emptyBin = path.join(root, "empty-bin");
    await mkdir(emptyBin);
    const missing = defaultConfig();
    const result = await executeTools({
      root,
      stack: STACK,
      config: missing,
      adapters: [knipAdapter],
      env: { PATH: emptyBin },
      platform: "linux",
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("unavailable");
    expect(execution?.reason?.trim()).not.toBe("");
    expect(result.requiredChecks).toEqual([]);
  });

  it("enforces a required tool: unavailable becomes a required check id", async () => {
    const root = await tempDir();
    const emptyBin = path.join(root, "empty-bin");
    await mkdir(emptyBin);
    const required = defaultConfig();
    required.tools.knip.enabled = "required";
    const result = await executeTools({
      root,
      stack: STACK,
      config: required,
      adapters: [knipAdapter],
      env: { PATH: emptyBin },
      platform: "linux",
    });

    expect(result.runs[0]?.execution.status).toBe("unavailable");
    expect(result.requiredChecks).toEqual(["tool:knip"]);
  });

  it("reports a disabled tool as skipped with a reason", async () => {
    const root = await tempDir();
    const disabled = defaultConfig();
    disabled.tools.knip.enabled = "disabled";
    const result = await executeTools({
      root,
      stack: STACK,
      config: disabled,
      adapters: [knipAdapter],
    });

    expect(result.runs[0]?.execution.status).toBe("skipped");
    expect(result.runs[0]?.execution.reason).toBe("disabled by configuration");
  });

  it("is not applicable on a stack without JavaScript or TypeScript", async () => {
    const root = await tempDir();
    await fakeKnip(root, "report");
    const result = await executeTools({
      root,
      stack: stackWithoutLanguages(),
      config: config(),
      adapters: [knipAdapter],
    });

    expect(result.runs[0]?.execution.status).toBe("not_applicable");
    expect(result.runs[0]?.execution.reason?.trim()).not.toBe("");
  });

  it("turns malformed JSON into an error with the parse code", async () => {
    const root = await tempDir();
    await fakeKnip(root, "malformed");
    const result = await executeTools({
      root,
      stack: STACK,
      config: config(),
      adapters: [knipAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("RVT_PARSE_ERROR");
  });

  it("turns a crashing tool into an error, not an empty pass", async () => {
    const root = await tempDir();
    await fakeKnip(root, "crash");
    const result = await executeTools({
      root,
      stack: STACK,
      config: config(),
      adapters: [knipAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("exited with code 2");
  });

  it("kills a hanging tool on timeout and reports the typed code", async () => {
    const root = await tempDir();
    await fakeKnip(root, "hang");
    const timeout = config();
    timeout.tools.knip.timeoutMs = 300;
    const result = await executeTools({
      root,
      stack: STACK,
      config: timeout,
      adapters: [knipAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("RVT_PROCESS_TIMEOUT");
    expect(result.interrupted).toBe(false);
  });

  it("flags an aborted run so the CLI can exit 130", async () => {
    const root = await tempDir();
    await fakeKnip(root, "report");
    const controller = new AbortController();
    controller.abort();
    const result = await executeTools({
      root,
      stack: STACK,
      config: config(),
      adapters: [knipAdapter],
      signal: controller.signal,
    });

    expect(result.interrupted).toBe(true);
    expect(result.runs[0]?.execution.status).toBe("error");
  });

  it("does nothing, and probes nothing, without selected adapters", async () => {
    const root = await tempDir();
    const result = await executeTools({
      root,
      stack: STACK,
      config: defaultConfig(),
      adapters: [],
    });

    expect(result).toEqual({ runs: [], requiredChecks: [], interrupted: false });
  });
});

/** `trivy --version` recorded from Trivy 0.77.0 with a local vulnerability DB. */
const TRIVY_VERSION_OUTPUT = `Version: 0.77.0
Vulnerability DB:
  Version: 2
  UpdatedAt: 2026-12-19 13:11:26.326022121 +0000 UTC
  NextUpdate: 2026-12-20 13:11:26.32602167 +0000 UTC
  DownloadedAt: 2026-12-19 16:57:01.79004633 +0000 UTC
`;

type FakeTrivyMode = "report" | "secret" | "empty" | "db-missing" | "db-error";

/**
 * Writes an executable fake Trivy into `<root>/bin` with the same shim pattern
 * as the fake Knip, so PATH resolution is exercised exactly like a real install.
 */
async function fakeTrivy(root: string, mode: FakeTrivyMode): Promise<void> {
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  const reportName = mode === "secret" ? "secret.json" : "vuln.json";
  const report = await readFile(path.join(repoRoot, "fixtures/tools/trivy", reportName), "utf8");
  const dbMissing = await readFile(
    path.join(repoRoot, "fixtures/tools/trivy/db-missing.txt"),
    "utf8",
  );

  const script = `const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write(${JSON.stringify(TRIVY_VERSION_OUTPUT)});
  process.exit(0);
}
if (mode === "empty") {
  process.stdout.write('{"SchemaVersion":2,"Trivy":{"Version":"0.77.0"},"Results":[]}\\n');
  process.exit(0);
}
if (mode === "db-missing") {
  process.stderr.write(${JSON.stringify(dbMissing)});
  process.exit(1);
}
if (mode === "db-error") {
  process.stderr.write("FATAL DB error: database error: disk I/O failure\\n");
  process.exit(1);
}
process.stdout.write(${JSON.stringify(report)});
process.exit(0);
`;
  await writeFile(path.join(bin, "trivy.mjs"), script, "utf8");

  if (isWindows) {
    await writeFile(
      path.join(bin, "trivy.cmd"),
      `@echo off\r\n"${process.execPath}" "%~dp0trivy.mjs" %*\r\n`,
      "utf8",
    );
  } else {
    const shim = path.join(bin, "trivy");
    await writeFile(
      shim,
      `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/trivy.mjs" "$@"\n`,
      "utf8",
    );
    await chmod(shim, 0o755);
  }
}

function trivyConfig() {
  const effective = defaultConfig();
  effective.tools.trivy.path = "bin/trivy";
  return effective;
}

describe("executeTools with Trivy", () => {
  it("records the database metadata Trivy exposes on its tool info", async () => {
    const root = await tempDir();
    await fakeTrivy(root, "report");
    const result = await executeTools({
      root,
      stack: STACK,
      config: trivyConfig(),
      adapters: [trivyAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.checkId).toBe("tool:trivy");
    expect(execution?.status).toBe("failed");
    expect((execution?.findings ?? []).length).toBeGreaterThan(0);
    expect(execution?.tool).toEqual({
      name: "trivy",
      version: "0.77.0",
      database: {
        version: "2",
        updatedAt: "2026-12-19 13:11:26.326022121 +0000 UTC",
      },
    });
  });

  it("never serializes a secret value", async () => {
    const root = await tempDir();
    await fakeTrivy(root, "secret");
    const result = await executeTools({
      root,
      stack: STACK,
      config: trivyConfig(),
      adapters: [trivyAdapter],
    });

    const serialized = JSON.stringify(result.runs[0]?.execution);
    expect(serialized).not.toContain("********************");
    expect(serialized).not.toContain("githubToken");
  });

  it("passes a valid report without findings", async () => {
    const root = await tempDir();
    await fakeTrivy(root, "empty");
    const result = await executeTools({
      root,
      stack: STACK,
      config: trivyConfig(),
      adapters: [trivyAdapter],
    });

    expect(result.runs[0]?.execution.status).toBe("passed");
    expect(result.runs[0]?.execution.findings).toEqual([]);
  });

  it("maps a missing vulnerability DB to unavailable with an update hint", async () => {
    const root = await tempDir();
    await fakeTrivy(root, "db-missing");
    const result = await executeTools({
      root,
      stack: STACK,
      config: trivyConfig(),
      adapters: [trivyAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("unavailable");
    expect(execution?.reason).toContain("trivy fs --download-db-only");
  });

  it("keeps a different database failure as an error", async () => {
    const root = await tempDir();
    await fakeTrivy(root, "db-error");
    const result = await executeTools({
      root,
      stack: STACK,
      config: trivyConfig(),
      adapters: [trivyAdapter],
    });

    const execution = result.runs[0]?.execution;
    expect(execution?.status).toBe("error");
    expect(execution?.reason).toContain("RVT_PARSE_ERROR");
  });

  it("reports a missing binary as unavailable and enforces it when required", async () => {
    const root = await tempDir();
    const emptyBin = path.join(root, "empty-bin");
    await mkdir(emptyBin);

    const optional = await executeTools({
      root,
      stack: STACK,
      config: defaultConfig(),
      adapters: [trivyAdapter],
      env: { PATH: emptyBin },
      platform: "linux",
    });
    expect(optional.runs[0]?.execution.status).toBe("unavailable");
    expect(optional.requiredChecks).toEqual([]);

    const requiredConfig = defaultConfig();
    requiredConfig.tools.trivy.enabled = "required";
    const required = await executeTools({
      root,
      stack: STACK,
      config: requiredConfig,
      adapters: [trivyAdapter],
      env: { PATH: emptyBin },
      platform: "linux",
    });
    expect(required.runs[0]?.execution.status).toBe("unavailable");
    expect(required.requiredChecks).toEqual(["tool:trivy"]);
  });
});
