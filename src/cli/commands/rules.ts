import { getRuleDetail, listRuleSummaries } from "../../core/registry/registry.js";
import {
  renderRuleDetailJson,
  renderRuleDetailTerminal,
  renderRulesListJson,
  renderRulesListTerminal,
} from "../../reporters/rules.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "../exit.js";
import type { OutputFormat } from "../options.js";
import { writeReport } from "../output.js";

export interface RulesCommandOptions {
  format: OutputFormat;
  output?: string;
  /** Already resolved from `--color`; ignored by the JSON reporter. */
  color: boolean;
  /** Injected by the CLI entry so this module never reads package.json. */
  rvtVersion: string;
}

export interface RulesStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: RulesStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * Runs `rvt rules list` and returns its process exit code. The report is the
 * only thing written to stdout; every diagnostic goes to stderr, so
 * `--format json` keeps stdout a single parseable document.
 */
export async function runRulesList(
  options: RulesCommandOptions,
  streams: RulesStreams = DEFAULT_STREAMS,
): Promise<number> {
  const refusal = refuseUnavailableFormat(options, streams);
  if (refusal !== undefined) {
    return refusal;
  }

  const rules = listRuleSummaries();
  const report =
    options.format === "json"
      ? renderRulesListJson(rules)
      : renderRulesListTerminal(rules, { rvtVersion: options.rvtVersion, color: options.color });
  return writeRulesReport(report, options, streams);
}

/**
 * Runs `rvt rules show <id>` and returns its process exit code. An unknown id
 * is a usage error (exit 2), never an empty document.
 */
export async function runRulesShow(
  id: string,
  options: RulesCommandOptions,
  streams: RulesStreams = DEFAULT_STREAMS,
): Promise<number> {
  const refusal = refuseUnavailableFormat(options, streams);
  if (refusal !== undefined) {
    return refusal;
  }

  const detail = getRuleDetail(id);
  if (detail === undefined) {
    const known = listRuleSummaries()
      .map((rule) => rule.id)
      .join(", ");
    streams.stderr.write(`rvt rules: unknown rule "${id}"\nKnown rules: ${known}\n`);
    return EXIT_INCOMPLETE;
  }

  const report =
    options.format === "json"
      ? renderRuleDetailJson(detail)
      : renderRuleDetailTerminal(detail, { rvtVersion: options.rvtVersion, color: options.color });
  return writeRulesReport(report, options, streams);
}

/** SARIF is not part of this stage; refusing beats silently printing something else. */
function refuseUnavailableFormat(
  options: RulesCommandOptions,
  streams: RulesStreams,
): number | undefined {
  if (options.format === "sarif") {
    streams.stderr.write("rvt rules: --format sarif is not available yet\n");
    return EXIT_INCOMPLETE;
  }
  return undefined;
}

async function writeRulesReport(
  report: string,
  options: RulesCommandOptions,
  streams: RulesStreams,
): Promise<number> {
  try {
    await writeReport(
      report,
      options.output === undefined
        ? { stdout: streams.stdout }
        : { output: options.output, stdout: streams.stdout },
    );
  } catch (error) {
    streams.stderr.write(`rvt rules: cannot write report: ${errorMessage(error)}\n`);
    return EXIT_INCOMPLETE;
  }

  if (options.output !== undefined) {
    streams.stderr.write(`Report written to ${options.output}\n`);
  }
  return EXIT_OK;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
