import { listRules } from "../../core/registry/registry.js";
import { assembleReport, type RuleRun } from "../../core/report/assemble.js";
import type { Severity } from "../../core/result/types.js";
import { detectStack } from "../../core/stack/detect.js";
import { renderJson } from "../../reporters/json.js";
import { renderTerminal } from "../../reporters/terminal.js";
import { EXIT_INCOMPLETE } from "../exit.js";
import type { OutputFormat } from "../options.js";
import { writeReport } from "../output.js";

export interface CheckOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  /** Already resolved from `--color`; ignored by the JSON reporter. */
  color: boolean;
  failOn: Severity;
  /** Injected by the CLI entry so this module never reads package.json. */
  rvtVersion: string;
}

export interface CheckStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: CheckStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * Runs `rvt check` and returns its process exit code. The report is the only
 * thing written to stdout; every diagnostic goes to stderr, so `--format json`
 * keeps stdout a single parseable document.
 */
export async function runCheck(
  options: CheckOptions,
  streams: CheckStreams = DEFAULT_STREAMS,
): Promise<number> {
  // Refuse before touching the project: SARIF is not part of stage 1 and a
  // silent fallback to the terminal report would be a lie to CI.
  if (options.format === "sarif") {
    streams.stderr.write("rvt check: --format sarif is not available yet\n");
    return EXIT_INCOMPLETE;
  }

  const detection = await detectStack(options.root);
  if (!detection.ok) {
    streams.stderr.write(`rvt check: ${detection.message}\n${detection.hint}\n`);
    return EXIT_INCOMPLETE;
  }
  const { stack } = detection;

  const startedAt = new Date().toISOString();
  const startMs = performance.now();
  const runs: RuleRun[] = [];
  for (const rule of listRules()) {
    const ruleStartMs = performance.now();
    try {
      const outcome = await rule.run({ root: stack.root, stack });
      runs.push({ rule, outcome, durationMs: elapsedMs(ruleStartMs) });
    } catch (error) {
      streams.stderr.write(`rvt check: ${rule.id} failed: ${errorMessage(error)}\n`);
      return EXIT_INCOMPLETE;
    }
  }

  const envelope = assembleReport({
    rvtVersion: options.rvtVersion,
    root: stack.root,
    stack,
    runs,
    startedAt,
    durationMs: elapsedMs(startMs),
    failOn: options.failOn,
  });

  const report =
    options.format === "json"
      ? renderJson(envelope)
      : renderTerminal(envelope, { color: options.color });

  try {
    await writeReport(
      report,
      options.output === undefined
        ? { stdout: streams.stdout }
        : { output: options.output, stdout: streams.stdout },
    );
  } catch (error) {
    streams.stderr.write(`rvt check: cannot write report: ${errorMessage(error)}\n`);
    return EXIT_INCOMPLETE;
  }

  if (options.output !== undefined) {
    streams.stderr.write(`Report written to ${options.output}\n`);
  }
  return envelope.run.exitCode;
}

function elapsedMs(startMs: number): number {
  return Math.max(0, Math.round(performance.now() - startMs));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
