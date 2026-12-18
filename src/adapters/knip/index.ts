import type { AdapterDefinition, AdapterParseResult } from "../../core/registry/adapters.js";
import { KNIP_TOOL } from "../../core/registry/tools.js";
import type { ProcessResult } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import { mapKnipIssues } from "./map.js";
import { parseKnipReport } from "./parse.js";

/** Byte caps for one Knip run: large JSON reports are legitimate, error dumps are not. */
export const KNIP_STDOUT_LIMIT_BYTES = 16 * 1024 * 1024;
export const KNIP_STDERR_LIMIT_BYTES = 1024 * 1024;

/** Characters of redacted stderr kept in an error message. */
const STDERR_EXCERPT_LENGTH = 200;

/** Knip: the first external adapter (Stage 5). */
export const knipAdapter: AdapterDefinition = {
  id: "knip",
  displayName: KNIP_TOOL.displayName,
  checkId: "tool:knip",
  toolId: "knip",
  applicability: (stack) =>
    stack.languages?.some(
      (language) => language.name === "javascript" || language.name === "typescript",
    ) ?? false,
  buildInvocation: (context) => ({
    command: context.tool.path,
    // The user's own Knip configuration is respected: no --config is passed.
    args: ["--reporter", "json", "--no-progress", "--no-config-hints"],
    cwd: context.root,
    timeoutMs: context.timeoutMs,
    maxStdoutBytes: KNIP_STDOUT_LIMIT_BYTES,
    maxStderrBytes: KNIP_STDERR_LIMIT_BYTES,
  }),
  parse: ({ stdout, stderr, process: result }) => parseKnipRun(stdout, stderr, result),
  defaultTimeoutMs: KNIP_TOOL.defaultTimeoutMs,
  docs: KNIP_TOOL.documentationPath,
};

/**
 * Interprets one finished run. Exit codes 0 and 1 both carry a JSON report
 * (Knip exits 1 when it found issues); anything else is an operational error,
 * never an empty pass.
 */
function parseKnipRun(stdout: string, stderr: string, result: ProcessResult): AdapterParseResult {
  if (!result.ok) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `Knip could not run (${result.code}): ${result.message}`,
      hint: "Check the Knip installation and the project configuration.",
    };
  }
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    const detail = stderrExcerpt(stderr);
    const ended =
      result.exitCode === null
        ? `Knip was terminated${result.signal === null ? "" : ` by ${result.signal}`}`
        : `Knip exited with code ${result.exitCode}`;
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `${ended}${detail}`,
      hint: "Run knip by hand in the project to see the error.",
    };
  }

  const parsed = parseKnipReport(stdout);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, findings: mapKnipIssues(parsed.issues) };
}

/** Redacted, single-line, bounded tail of stderr for an error message. */
function stderrExcerpt(stderr: string): string {
  const text = redactExcerpt(stderr, STDERR_EXCERPT_LENGTH).text.replace(/\s+/g, " ").trim();
  return text === "" ? "" : `: ${text}`;
}
