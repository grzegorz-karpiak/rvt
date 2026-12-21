import type { AdapterDefinition, AdapterParseResult } from "../../core/registry/adapters.js";
import { ACTIONLINT_TOOL } from "../../core/registry/tools.js";
import type { ProcessResult } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import { buildActionlintInvocation } from "./invoke.js";
import { mapActionlintIssues } from "./map.js";
import { parseActionlintOutput } from "./parse.js";

/** Characters of redacted stderr kept in an error message. */
const STDERR_EXCERPT_LENGTH = 200;

/** actionlint: GitHub Actions workflow linting (Stage 11). */
export const actionlintAdapter: AdapterDefinition = {
  id: "actionlint",
  displayName: ACTIONLINT_TOOL.displayName,
  checkId: "tool:actionlint",
  toolId: "actionlint",
  // Without a workflow file there is nothing for actionlint to lint.
  applicability: (stack) => (stack.infrastructure?.githubWorkflows.length ?? 0) > 0,
  buildInvocation: (context) => buildActionlintInvocation(context),
  parse: ({ stdout, stderr, process: result }) => parseActionlintRun(stdout, stderr, result),
  defaultTimeoutMs: ACTIONLINT_TOOL.defaultTimeoutMs,
  docs: ACTIONLINT_TOOL.documentationPath,
};

/**
 * Interprets one finished run. Exit codes 0 and 1 are the documented outcomes
 * (1 means "problems found"); anything else is an operational error, never an
 * empty pass. Exit 1 without output is inconsistent and also an error.
 */
function parseActionlintRun(
  stdout: string,
  stderr: string,
  result: ProcessResult,
): AdapterParseResult {
  if (!result.ok) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `actionlint could not run (${result.code}): ${result.message}`,
      hint: "Check the actionlint installation and the workflow files.",
    };
  }
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    const detail = stderrExcerpt(stderr);
    const ended =
      result.exitCode === null
        ? `actionlint was terminated${result.signal === null ? "" : ` by ${result.signal}`}`
        : `actionlint exited with code ${result.exitCode}`;
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `${ended}${detail}`,
      hint: "Run actionlint by hand in the project to see the error.",
    };
  }
  if (result.exitCode === 1 && stdout.trim() === "") {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: "actionlint exited with code 1 but produced no JSON output",
      hint: "Run actionlint -format '{{json .}}' by hand in the project to see its output.",
    };
  }

  const parsed = parseActionlintOutput(stdout);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, findings: mapActionlintIssues(parsed.issues) };
}

/** Redacted, single-line, bounded tail of stderr for an error message. */
function stderrExcerpt(stderr: string): string {
  const text = redactExcerpt(stderr, STDERR_EXCERPT_LENGTH).text.replace(/\s+/g, " ").trim();
  return text === "" ? "" : `: ${text}`;
}
