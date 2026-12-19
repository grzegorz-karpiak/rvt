import type { AdapterDefinition, AdapterParseResult } from "../../core/registry/adapters.js";
import { TRIVY_TOOL } from "../../core/registry/tools.js";
import type { ProcessResult } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import { buildTrivyInvocation } from "./invoke.js";

/** Characters of redacted stderr kept in an error message. */
const STDERR_EXCERPT_LENGTH = 200;

/** Trivy: vulnerability and secret scanning (Stage 6). */
export const trivyAdapter: AdapterDefinition = {
  id: "trivy",
  displayName: TRIVY_TOOL.displayName,
  checkId: "tool:trivy",
  toolId: "trivy",
  // Secrets can leak into any tree, and vulnerability scanning covers
  // ecosystems the JavaScript/TypeScript stack model does not detect.
  applicability: () => true,
  buildInvocation: (context) => buildTrivyInvocation(context),
  parse: ({ stderr, process: result }) => parseTrivyRun(stderr, result),
  defaultTimeoutMs: TRIVY_TOOL.defaultTimeoutMs,
  docs: TRIVY_TOOL.documentationPath,
};

/**
 * Interprets one finished run. Until the strict parser lands (S6-04) even a
 * successful run is an explicit parse error: the adapter never reports an
 * empty pass it cannot justify.
 */
function parseTrivyRun(stderr: string, result: ProcessResult): AdapterParseResult {
  if (!result.ok) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `Trivy could not run (${result.code}): ${result.message}`,
      hint: "Check the Trivy installation and the project configuration.",
    };
  }
  if (result.exitCode !== 0) {
    const detail = stderrExcerpt(stderr);
    const ended =
      result.exitCode === null
        ? `Trivy was terminated${result.signal === null ? "" : ` by ${result.signal}`}`
        : `Trivy exited with code ${result.exitCode}`;
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `${ended}${detail}`,
      hint: "Run trivy fs by hand in the project to see the error.",
    };
  }
  return {
    ok: false,
    code: "RVT_PARSE_ERROR",
    message: "Trivy report parsing is not implemented yet",
    hint: "The adapter skeleton lands before the strict parser (S6-04).",
  };
}

/** Redacted, single-line, bounded tail of stderr for an error message. */
function stderrExcerpt(stderr: string): string {
  const text = redactExcerpt(stderr, STDERR_EXCERPT_LENGTH).text.replace(/\s+/g, " ").trim();
  return text === "" ? "" : `: ${text}`;
}
