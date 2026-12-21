import type { AdapterContext } from "../../core/registry/adapters.js";
import type { ProcessSpec } from "../../process/exec.js";

/** Byte caps for one zizmor run: JSON findings grow with the workflow count. */
export const ZIZMOR_STDOUT_LIMIT_BYTES = 16 * 1024 * 1024;
export const ZIZMOR_STDERR_LIMIT_BYTES = 1024 * 1024;

/**
 * Shell-free security audit of the repository root. Offline is the default:
 * `tools.zizmor.online: true` drops `--offline`, which is network access. Any
 * token is inherited from the environment; RVT never sets or configures one.
 */
export function buildZizmorInvocation(context: AdapterContext): ProcessSpec {
  const online = context.config.tools.zizmor.online;
  return {
    command: context.tool.path,
    args: ["--format=json-v1", ...(online ? [] : ["--offline"]), "."],
    cwd: context.root,
    timeoutMs: context.timeoutMs,
    maxStdoutBytes: ZIZMOR_STDOUT_LIMIT_BYTES,
    maxStderrBytes: ZIZMOR_STDERR_LIMIT_BYTES,
  };
}
