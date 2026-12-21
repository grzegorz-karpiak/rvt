import type { AdapterContext } from "../../core/registry/adapters.js";
import type { ProcessSpec } from "../../process/exec.js";

/** Byte caps for one actionlint run: JSONL findings are small, error dumps are not. */
export const ACTIONLINT_STDOUT_LIMIT_BYTES = 4 * 1024 * 1024;
export const ACTIONLINT_STDERR_LIMIT_BYTES = 1024 * 1024;

/**
 * Shell-free workflow lint of the repository root. `{{json .}}` emits one JSON
 * record per line; shellcheck and pyflakes are disabled because RVT must not
 * depend on their presence (a user who wants them runs actionlint by hand).
 */
export function buildActionlintInvocation(context: AdapterContext): ProcessSpec {
  return {
    command: context.tool.path,
    args: ["-format", "{{json .}}", "-no-color", "-shellcheck=", "-pyflakes="],
    cwd: context.root,
    timeoutMs: context.timeoutMs,
    maxStdoutBytes: ACTIONLINT_STDOUT_LIMIT_BYTES,
    maxStderrBytes: ACTIONLINT_STDERR_LIMIT_BYTES,
  };
}
