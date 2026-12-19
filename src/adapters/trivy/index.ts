import type { AdapterDefinition, AdapterParseResult } from "../../core/registry/adapters.js";
import { TRIVY_TOOL } from "../../core/registry/tools.js";
import type { ProcessResult } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import { buildTrivyInvocation } from "./invoke.js";
import { mapTrivyFindings } from "./map.js";
import { parseTrivyReport } from "./parse.js";

/** Characters of redacted stderr kept in an error message. */
const STDERR_EXCERPT_LENGTH = 200;

/**
 * Stable part of the stderr Trivy prints when no vulnerability DB exists and
 * updates are skipped (recorded from Trivy 0.77.0, see the db-missing fixture).
 * A conventional timestamp precedes it, so the match starts at the message.
 */
const MISSING_DATABASE_PATTERN =
  /DB error: database error: --skip-db-update cannot be specified on the first run/;

/** Hint shown when Trivy has no local DB; RVT never downloads it. */
const DOWNLOAD_DATABASE_HINT =
  "Download it once with `trivy fs --download-db-only`; RVT never updates the database itself.";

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
  parse: ({ stdout, stderr, process: result }) => parseTrivyRun(stdout, stderr, result),
  defaultTimeoutMs: TRIVY_TOOL.defaultTimeoutMs,
  docs: TRIVY_TOOL.documentationPath,
};

/**
 * Interprets one finished run. `--exit-code 0` keeps findings at exit 0, so a
 * non-zero exit is always operational: a missing database becomes an honest
 * `unavailable` (through the note) and anything else an error.
 */
function parseTrivyRun(stdout: string, stderr: string, result: ProcessResult): AdapterParseResult {
  if (!result.ok) {
    return {
      ok: false,
      code: "RVT_PARSE_ERROR",
      message: `Trivy could not run (${result.code}): ${result.message}`,
      hint: "Check the Trivy installation and the project configuration.",
    };
  }
  if (result.exitCode !== 0) {
    if (MISSING_DATABASE_PATTERN.test(stderr)) {
      return {
        ok: true,
        findings: [],
        note: `Trivy's vulnerability database is missing. ${DOWNLOAD_DATABASE_HINT}`,
      };
    }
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

  // A non-empty report is the only successful shape: no JSON is never a pass.
  const parsed = parseTrivyReport(stdout);
  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.code,
      message: parsed.message,
      ...(parsed.hint === undefined ? {} : { hint: parsed.hint }),
    };
  }
  return { ok: true, findings: mapTrivyFindings(parsed.findings) };
}

/** Redacted, single-line, bounded tail of stderr for an error message. */
function stderrExcerpt(stderr: string): string {
  const text = redactExcerpt(stderr, STDERR_EXCERPT_LENGTH).text.replace(/\s+/g, " ").trim();
  return text === "" ? "" : `: ${text}`;
}
