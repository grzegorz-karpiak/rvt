import type { AdapterDefinition, AdapterParseResult } from "../../core/registry/adapters.js";
import { ZIZMOR_TOOL } from "../../core/registry/tools.js";
import type { ProcessResult } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import { buildZizmorInvocation } from "./invoke.js";
import { mapZizmorIssues } from "./map.js";
import { parseZizmorOutput } from "./parse.js";

/** Characters of redacted stderr kept in an error message. */
const STDERR_EXCERPT_LENGTH = 200;

/** zizmor: GitHub Actions security audits (Stage 12). */
export const zizmorAdapter: AdapterDefinition = {
  id: "zizmor",
  displayName: ZIZMOR_TOOL.displayName,
  checkId: "tool:zizmor",
  toolId: "zizmor",
  // Without a workflow file there is nothing for zizmor to audit.
  applicability: (stack) => (stack.infrastructure?.githubWorkflows.length ?? 0) > 0,
  buildInvocation: (context) => buildZizmorInvocation(context),
  parse: ({ stdout, stderr, process: result }) => parseZizmorRun(stdout, stderr, result),
  defaultTimeoutMs: ZIZMOR_TOOL.defaultTimeoutMs,
  docs: ZIZMOR_TOOL.documentationPath,
};

/**
 * Interprets one finished run. zizmor exits 0 on success, 11–14 when audits
 * produced findings and 1/2/3 for errors (3 = no inputs collected). The exit
 * code alone never decides the status: the JSON document is always parsed.
 */
function parseZizmorRun(stdout: string, stderr: string, result: ProcessResult): AdapterParseResult {
  if (!result.ok) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `zizmor could not run (${result.code}): ${result.message}`,
      hint: "Check the zizmor installation and the workflow files.",
    };
  }
  if (result.exitCode === null) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `zizmor was terminated${result.signal === null ? "" : ` by ${result.signal}`}`,
      hint: "Run zizmor by hand in the project to see the error.",
    };
  }
  if (result.exitCode === 3) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `zizmor collected no workflow inputs${stderrExcerpt(stderr)}`,
      hint: "Check that .github/workflows exists and holds valid workflow files.",
    };
  }

  const findingsExit = result.exitCode >= 11 && result.exitCode <= 14;
  if (result.exitCode !== 0 && !findingsExit) {
    const detail = stderrExcerpt(stderr);
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `zizmor exited with code ${result.exitCode}${detail}`,
      hint: "Run zizmor by hand in the project to see the error.",
    };
  }

  const parsed = parseZizmorOutput(stdout);
  if (!parsed.ok) {
    return parsed;
  }
  if (findingsExit && parsed.issues.length === 0) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `zizmor exited with findings code ${result.exitCode} but reported no findings`,
      hint: "Run zizmor --format=json-v1 by hand in the project to see its output.",
    };
  }
  return { ok: true, findings: mapZizmorIssues(parsed.issues) };
}

/** Redacted, single-line, bounded tail of stderr for an error message. */
function stderrExcerpt(stderr: string): string {
  const text = redactExcerpt(stderr, STDERR_EXCERPT_LENGTH).text.replace(/\s+/g, " ").trim();
  return text === "" ? "" : `: ${text}`;
}
