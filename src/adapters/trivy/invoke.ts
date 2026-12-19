import type { AdapterContext } from "../../core/registry/adapters.js";
import type { ProcessSpec } from "../../process/exec.js";

/** Byte caps for one Trivy run: large JSON reports are legitimate, error dumps are not. */
export const TRIVY_STDOUT_LIMIT_BYTES = 16 * 1024 * 1024;
export const TRIVY_STDERR_LIMIT_BYTES = 1024 * 1024;

/**
 * `--timeout` takes whole seconds; round up so Trivy never gives up before
 * RVT's own process cap does.
 */
export function trivyTimeoutSeconds(timeoutMs: number): number {
  return Math.max(1, Math.ceil(timeoutMs / 1000));
}

/**
 * Shell-free filesystem scan of the repository root. The target is `.` so
 * artifact names in the report stay relative and deterministic, and every flag
 * that could touch the network or the project tree is disabled.
 */
export function buildTrivyInvocation(context: AdapterContext): ProcessSpec {
  return {
    command: context.tool.path,
    args: [
      "fs",
      "--scanners",
      "vuln,secret",
      "--format",
      "json",
      "--no-progress",
      "--quiet",
      "--skip-db-update",
      "--skip-check-update",
      "--skip-version-check",
      "--disable-telemetry",
      "--exit-code",
      "0",
      "--timeout",
      `${trivyTimeoutSeconds(context.timeoutMs)}s`,
      ".",
    ],
    cwd: context.root,
    timeoutMs: context.timeoutMs,
    maxStdoutBytes: TRIVY_STDOUT_LIMIT_BYTES,
    maxStderrBytes: TRIVY_STDERR_LIMIT_BYTES,
  };
}
