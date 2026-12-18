import { CONFIG_FILE_NAME, formatConfigIssues, loadConfig } from "../../core/config/load.js";
import {
  hasUnreadyRequiredTool,
  inspectTools,
  type ToolReport,
} from "../../core/registry/tools.js";
import {
  renderToolsCheckTerminal,
  renderToolsJson,
  renderToolsListTerminal,
} from "../../reporters/tools.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "../exit.js";
import type { OutputFormat } from "../options.js";
import { writeReport } from "../output.js";

export interface ToolsCommandOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  /** Already resolved from `--color`; ignored by the JSON reporter. */
  color: boolean;
  /** `--config <path>`; undefined means `<root>/rvt.config.json` when present. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
  /** Injected by the CLI entry so this module never reads package.json. */
  rvtVersion: string;
}

export interface ToolsStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: ToolsStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * Runs `rvt tools list` and returns its process exit code. Readiness is
 * reported, never enforced here: the exit stays 0 on a completed inspection.
 */
export async function runToolsList(
  options: ToolsCommandOptions,
  streams: ToolsStreams = DEFAULT_STREAMS,
): Promise<number> {
  const refusal = refuseUnavailableFormat(options, streams);
  if (refusal !== undefined) {
    return refusal;
  }

  const reports = await inspectToolsCommand(options, streams);
  if (reports === undefined) {
    return EXIT_INCOMPLETE;
  }

  const report =
    options.format === "json"
      ? renderToolsJson(reports)
      : renderToolsListTerminal(reports, { rvtVersion: options.rvtVersion, color: options.color });
  return writeToolsReport(report, options, streams);
}

/**
 * Runs `rvt tools check` and returns its process exit code: 2 when a
 * `required` tool is unavailable or unsupported, 0 otherwise.
 */
export async function runToolsCheck(
  options: ToolsCommandOptions,
  streams: ToolsStreams = DEFAULT_STREAMS,
): Promise<number> {
  const refusal = refuseUnavailableFormat(options, streams);
  if (refusal !== undefined) {
    return refusal;
  }

  const reports = await inspectToolsCommand(options, streams);
  if (reports === undefined) {
    return EXIT_INCOMPLETE;
  }

  const report =
    options.format === "json"
      ? renderToolsJson(reports)
      : renderToolsCheckTerminal(reports, { rvtVersion: options.rvtVersion, color: options.color });
  const written = await writeToolsReport(report, options, streams);
  if (written !== EXIT_OK) {
    return written;
  }
  return hasUnreadyRequiredTool(reports) ? EXIT_INCOMPLETE : EXIT_OK;
}

/** Loads the effective config; an invalid file is a usage error, never defaults. */
async function inspectToolsCommand(
  options: ToolsCommandOptions,
  streams: ToolsStreams,
): Promise<ToolReport[] | undefined> {
  const loaded = await loadConfig({
    root: options.root,
    ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    ...(options.noConfig ? { noConfig: true } : {}),
  });
  if (!loaded.ok) {
    const file = options.configPath ?? CONFIG_FILE_NAME;
    streams.stderr.write(
      `rvt tools: invalid configuration\n${formatConfigIssues(file, loaded.issues)}\n`,
    );
    return undefined;
  }
  return inspectTools({ root: options.root, config: loaded.config });
}

/** SARIF is not part of this stage; refusing beats silently printing something else. */
function refuseUnavailableFormat(
  options: ToolsCommandOptions,
  streams: ToolsStreams,
): number | undefined {
  if (options.format === "sarif") {
    streams.stderr.write("rvt tools: --format sarif is not available yet\n");
    return EXIT_INCOMPLETE;
  }
  return undefined;
}

async function writeToolsReport(
  report: string,
  options: ToolsCommandOptions,
  streams: ToolsStreams,
): Promise<number> {
  try {
    await writeReport(
      report,
      options.output === undefined
        ? { stdout: streams.stdout }
        : { output: options.output, stdout: streams.stdout },
    );
  } catch (error) {
    streams.stderr.write(`rvt tools: cannot write report: ${errorMessage(error)}\n`);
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
