import { type ChildProcess, spawnSync } from "node:child_process";
import { spawn } from "cross-spawn";

/** Why a process run produced no trustworthy result. */
export type ProcessFailureCode =
  "RVT_PROCESS_TIMEOUT" | "RVT_OUTPUT_LIMIT" | "RVT_PROCESS_SPAWN" | "RVT_PROCESS_INTERRUPTED";

export interface ProcessSpec {
  /** Executable name or path; resolved through PATH/PATHEXT, never a shell string. */
  command: string;
  /** Arguments passed as an array, so no shell ever interprets them. */
  args: readonly string[];
  cwd: string;
  /** Environment passed to the child (see `envMode`); never printed. */
  env?: NodeJS.ProcessEnv;
  /**
   * `inherit` (default) merges `env` over the current environment; `replace`
   * passes `env` exactly, which is how an allowlist mode keeps everything else out.
   */
  envMode?: "inherit" | "replace";
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  /** SIGINT/cancellation: kills the process tree and reports an interrupted run. */
  signal?: AbortSignal;
}

export interface ProcessSuccess {
  ok: true;
  /** A non-zero exit is a normal result: adapters interpret it. */
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

export interface ProcessFailure {
  ok: false;
  code: ProcessFailureCode;
  message: string;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
}

export type ProcessResult = ProcessSuccess | ProcessFailure;

/**
 * Runs one external process without a shell and returns a bounded, structured
 * result. It never rejects: a missing executable, a timeout, an output overflow
 * or an abort is a typed failure, so callers decide how to report it. The whole
 * process tree is killed on timeout/overflow/abort (POSIX process group,
 * Windows `taskkill /T /F`), and stdout/stderr are capped by bytes.
 */
export async function runProcess(spec: ProcessSpec): Promise<ProcessResult> {
  const startedAt = process.hrtime.bigint();
  const elapsedMs = (): number => Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6);

  if (spec.signal?.aborted) {
    return {
      ok: false,
      code: "RVT_PROCESS_INTERRUPTED",
      message: "the run was interrupted before the process started",
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      exitCode: null,
      signal: null,
      durationMs: elapsedMs(),
    };
  }

  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd,
    env:
      spec.env === undefined
        ? process.env
        : spec.envMode === "replace"
          ? spec.env
          : { ...process.env, ...spec.env },
    // Literal no-shell execution: arguments can never become commands.
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    // POSIX: the child leads its own group, so killing -pid kills descendants.
    // Windows: taskkill /T walks the tree, so no detached process is needed.
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  const stdout = new OutputCapture(spec.maxStdoutBytes);
  const stderr = new OutputCapture(spec.maxStderrBytes);

  return new Promise<ProcessResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (result: ProcessResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      spec.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const captured = (): Pick<
      ProcessFailure,
      "stdout" | "stderr" | "stdoutTruncated" | "stderrTruncated"
    > => ({
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.truncated,
      stderrTruncated: stderr.truncated,
    });

    const stop = (code: ProcessFailureCode, message: string): void => {
      if (settled) {
        return;
      }
      killTree(child);
      finish({
        ok: false,
        code,
        message,
        ...captured(),
        exitCode: null,
        signal: null,
        durationMs: elapsedMs(),
      });
    };

    const onAbort = (): void => stop("RVT_PROCESS_INTERRUPTED", "the run was interrupted");
    spec.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.push(chunk)) {
        stop("RVT_OUTPUT_LIMIT", `stdout exceeded ${spec.maxStdoutBytes} bytes`);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.push(chunk)) {
        stop("RVT_OUTPUT_LIMIT", `stderr exceeded ${spec.maxStderrBytes} bytes`);
      }
    });

    child.on("error", (error: Error) => {
      finish({
        ok: false,
        code: "RVT_PROCESS_SPAWN",
        message: `cannot run ${spec.command}: ${error.message}`,
        ...captured(),
        exitCode: null,
        signal: null,
        durationMs: elapsedMs(),
      });
    });

    child.on("close", (code, signal) => {
      finish({
        ok: true,
        exitCode: code,
        signal,
        ...captured(),
        durationMs: elapsedMs(),
      });
    });

    timer = setTimeout(() => {
      stop("RVT_PROCESS_TIMEOUT", `timed out after ${spec.timeoutMs} ms`);
    }, spec.timeoutMs);
  });
}

/** Best-effort kill of a process and its descendants, per platform. */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    // The child is its own group leader (detached), so the negative pid kills
    // the whole tree, not just the direct process.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone: nothing left to kill.
    }
  }
}

/** Byte-bounded output accumulator; the cap is never exceeded. */
class OutputCapture {
  private readonly chunks: Buffer[] = [];
  private bytes = 0;
  truncated = false;

  constructor(private readonly limit: number) {}

  /** Returns true when the chunk overflowed the cap (the caller kills the process). */
  push(chunk: Buffer): boolean {
    if (this.bytes + chunk.length > this.limit) {
      const room = this.limit - this.bytes;
      if (room > 0) {
        this.chunks.push(chunk.subarray(0, room));
      }
      this.bytes = this.limit;
      this.truncated = true;
      return true;
    }
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    return false;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
