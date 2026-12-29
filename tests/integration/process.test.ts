import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type ProcessSpec, runProcess } from "../../src/process/exec.js";

const created: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rvt-process-"));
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

function spec(overrides: Partial<ProcessSpec> & Pick<ProcessSpec, "command" | "cwd">): ProcessSpec {
  return {
    args: [],
    timeoutMs: 5_000,
    maxStdoutBytes: 64 * 1024,
    maxStderrBytes: 64 * 1024,
    ...overrides,
  };
}

/** Runs a script with the current Node executable. */
function nodeSpec(file: string, cwd: string, args: string[] = []): ProcessSpec {
  return spec({ command: process.execPath, args: [file, ...args], cwd });
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

afterAll(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("runProcess", () => {
  it("captures stdout, stderr and a non-zero exit as a normal result", async () => {
    const { dir, file } = await script(
      'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3;',
    );

    const result = await runProcess(nodeSpec(file, dir));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.exitCode).toBe(3);
      expect(result.signal).toBeNull();
      expect(result.stdout).toBe("out");
      expect(result.stderr).toBe("err");
      expect(result.stdoutTruncated).toBe(false);
    }
  });

  it("passes arguments literally, without a shell", async () => {
    const { dir, file } = await script("process.stdout.write(process.argv.slice(2).join('|'));");

    const result = await runProcess(nodeSpec(file, dir, ["a; echo hacked", "$HOME"]));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.stdout).toBe("a; echo hacked|$HOME");
    }
  });

  it("merges env overrides over the inherited environment", async () => {
    const { dir, file } = await script(
      'process.stdout.write((process.env.RVT_TEST_VALUE ?? "unset") + ":" + (process.env.PATH === undefined ? "no-path" : "path"));',
    );

    const result = await runProcess(
      spec({
        command: process.execPath,
        args: [file],
        cwd: dir,
        env: { RVT_TEST_VALUE: "from-spec" },
      }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.stdout).toBe("from-spec:path");
    }
  });

  it("replaces the environment exactly when envMode is replace", async () => {
    const { dir, file } = await script(
      "process.stdout.write(JSON.stringify({ value: process.env.RVT_TEST_VALUE ?? null, path: process.env.PATH ?? null }));",
    );

    const result = await runProcess(
      spec({
        command: process.execPath,
        args: [file],
        cwd: dir,
        env: { RVT_TEST_VALUE: "only-this" },
        envMode: "replace",
      }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      const parsed = JSON.parse(result.stdout) as { value: string | null; path: string | null };
      expect(parsed.value).toBe("only-this");
      // Windows may inject PATH during process creation; the replace contract
      // must still prevent unrelated ambient vars from leaking.
      if (process.platform !== "win32") {
        expect(parsed.path).toBeNull();
      }
    }
  });

  it("runs in the requested working directory", async () => {
    const { dir, file } = await script("process.stdout.write(process.cwd());");

    const result = await runProcess(nodeSpec(file, dir));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(await realpath(result.stdout)).toBe(await realpath(dir));
    }
  });

  it("reports a missing executable as a spawn failure", async () => {
    const dir = await tempDir();

    const result = await runProcess(
      spec({ command: path.join(dir, "definitely-missing-binary"), cwd: dir }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PROCESS_SPAWN");
      expect(result.message).toContain("definitely-missing-binary");
    }
  });

  it("times out and kills the child process tree", async () => {
    const { dir, file } = await script(`
      const { spawn } = require("node:child_process");
      const marker = process.argv[2];
      spawn(process.execPath, ["-e", "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'late'), 700)", marker], { stdio: "ignore" });
      setInterval(() => {}, 1000);
    `);
    const marker = path.join(dir, "marker.txt");

    const result = await runProcess(
      spec({ command: process.execPath, args: [file, marker], cwd: dir, timeoutMs: 250 }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PROCESS_TIMEOUT");
      expect(result.durationMs).toBeLessThan(5_000);
    }
    // The grandchild would write at ~700 ms; after the kill it must never do so.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(await exists(marker)).toBe(false);
  });

  it("caps stdout, records truncation and kills the process", async () => {
    const { dir, file } = await script(
      "process.stdout.write('x'.repeat(100000)); setInterval(() => {}, 1000);",
    );

    const result = await runProcess(
      spec({ command: process.execPath, args: [file], cwd: dir, maxStdoutBytes: 1024 }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_OUTPUT_LIMIT");
      expect(result.stdoutTruncated).toBe(true);
      expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(1024);
    }
  });

  it("keeps output that exactly fits the cap", async () => {
    const { dir, file } = await script("process.stdout.write('a'.repeat(4096));");

    const result = await runProcess(
      spec({ command: process.execPath, args: [file], cwd: dir, maxStdoutBytes: 4096 }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.stdout).toHaveLength(4096);
      expect(result.stdoutTruncated).toBe(false);
    }
  });

  it("stops the process when the signal aborts", async () => {
    const { dir, file } = await script("setInterval(() => {}, 1000);");
    const controller = new AbortController();

    const pending = runProcess(
      spec({ command: process.execPath, args: [file], cwd: dir, signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 100);
    const result = await pending;

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PROCESS_INTERRUPTED");
    }
  });

  it("refuses to start when the signal is already aborted", async () => {
    const dir = await tempDir();
    const controller = new AbortController();
    controller.abort();

    const result = await runProcess(
      spec({
        command: path.join(dir, "never-started"),
        cwd: dir,
        signal: controller.signal,
      }),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RVT_PROCESS_INTERRUPTED");
    }
  });
});
