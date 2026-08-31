import { detectStack } from "../../core/stack/detect.js";
import { InvalidIgnorePatternError, normalizeIgnorePatterns } from "../../core/stack/ignore.js";
import { renderStackJson, renderStackTerminal } from "../../reporters/stack.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "../exit.js";
import type { OutputFormat } from "../options.js";
import { writeReport } from "../output.js";

export interface StackCommandOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  /** Already resolved from `--color`; ignored by the JSON reporter. */
  color: boolean;
  /** Raw `--ignore` values; validated and normalized before discovery. */
  ignore: string[];
  /** Injected by the CLI entry so this module never reads package.json. */
  rvtVersion: string;
}

export interface StackStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: StackStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * Runs `rvt stack` and returns its process exit code. The report is the only
 * thing written to stdout; every diagnostic goes to stderr, so `--format json`
 * keeps stdout a single parseable StackModel document.
 */
export async function runStack(
  options: StackCommandOptions,
  streams: StackStreams = DEFAULT_STREAMS,
): Promise<number> {
  // Refuse before touching the project: silently falling back to the terminal
  // report would be a lie to CI.
  if (options.format === "sarif") {
    streams.stderr.write("rvt stack: --format sarif is not available yet\n");
    return EXIT_INCOMPLETE;
  }

  // Discovery normalizes again (idempotently), but validating here turns a bad
  // pattern into a usage message instead of an "internal error".
  let ignore: string[];
  try {
    ignore = normalizeIgnorePatterns(options.ignore);
  } catch (error) {
    if (error instanceof InvalidIgnorePatternError) {
      streams.stderr.write(`rvt stack: ${error.message}\n`);
      return EXIT_INCOMPLETE;
    }
    throw error;
  }

  const detection = await detectStack(options.root, { ignore });
  if (!detection.ok) {
    streams.stderr.write(`rvt stack: ${detection.message}\n${detection.hint}\n`);
    return EXIT_INCOMPLETE;
  }
  const { stack } = detection;

  const report =
    options.format === "json"
      ? renderStackJson(stack)
      : renderStackTerminal(stack, { rvtVersion: options.rvtVersion, color: options.color });

  try {
    await writeReport(
      report,
      options.output === undefined
        ? { stdout: streams.stdout }
        : { output: options.output, stdout: streams.stdout },
    );
  } catch (error) {
    streams.stderr.write(`rvt stack: cannot write report: ${errorMessage(error)}\n`);
    return EXIT_INCOMPLETE;
  }

  if (options.output !== undefined) {
    streams.stderr.write(`Report written to ${options.output}\n`);
  }
  // Ambiguity is a result, not a failure: it is reported and the exit stays 0.
  return EXIT_OK;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
