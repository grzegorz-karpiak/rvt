import { CONFIG_FILE_NAME, formatConfigIssues, loadConfig } from "../../core/config/load.js";
import { listAdapters } from "../../core/registry/adapters.js";
import { type ExecuteCustomChecksResult, executeCustomChecks } from "../../core/registry/custom.js";
import {
  type ExecuteCustomToolsResult,
  executeCustomTools,
} from "../../core/registry/custom-tools.js";
import { listRules } from "../../core/registry/registry.js";
import { assembleReport, type RuleRun } from "../../core/report/assemble.js";
import type { ProfileName } from "../../core/result/envelope.js";
import type { Severity } from "../../core/result/types.js";
import { type ExecuteToolsResult, executeTools } from "../../core/scheduler/execute.js";
import {
  type CustomSelection,
  type CustomToolSelection,
  type Selection,
  selectCustomChecks,
  selectCustomTools,
  selectRules,
  selectTools,
  type ToolSelection,
  UnknownRuleError,
} from "../../core/scheduler/select.js";
import { detectStack } from "../../core/stack/detect.js";
import { InvalidIgnorePatternError, unionIgnorePatterns } from "../../core/stack/ignore.js";
import { renderJson } from "../../reporters/json.js";
import { renderSarif } from "../../reporters/sarif.js";
import { renderTerminal } from "../../reporters/terminal.js";
import { EXIT_INCOMPLETE, EXIT_INTERRUPTED } from "../exit.js";
import type { OutputFormat } from "../options.js";
import { writeReport } from "../output.js";

export interface CheckOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  /** Already resolved from `--color`; ignored by the JSON reporter. */
  color: boolean;
  /** `--fail-on` when explicit; the config or policy default applies otherwise. */
  failOn?: Severity;
  /** `--profile` when explicit; the config or default profile applies otherwise. */
  profile?: ProfileName;
  /** Repeatable `--rule` ids; empty means every rule in the profile. */
  rules: string[];
  /** Repeatable `--ignore` globs; unioned with `ignore.paths` from config. */
  ignore: string[];
  /** `--config <path>`; undefined means `<root>/rvt.config.json` when present. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
  /** `--no-custom`: skip every custom check, even one named by `--rule`. */
  noCustom: boolean;
  /** `--safe-mode`: skip every check that executes project code. */
  safeMode: boolean;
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
  // Invalid config never falls back to defaults: a check run that silently
  // ignored the file would report on a policy the user did not choose.
  const loaded = await loadConfig({
    root: options.root,
    ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    ...(options.noConfig ? { noConfig: true } : {}),
  });
  if (!loaded.ok) {
    const file = options.configPath ?? CONFIG_FILE_NAME;
    streams.stderr.write(
      `rvt check: invalid configuration\n${formatConfigIssues(file, loaded.issues)}\n`,
    );
    return EXIT_INCOMPLETE;
  }
  const { config } = loaded;

  let ignore: string[];
  try {
    ignore = unionIgnorePatterns(config.ignore.paths, options.ignore);
  } catch (error) {
    if (error instanceof InvalidIgnorePatternError) {
      streams.stderr.write(`rvt check: ${error.message}\n`);
      return EXIT_INCOMPLETE;
    }
    throw error;
  }

  // One effective profile for rules, tools and custom checks: the CLI wins over the config.
  const profile = options.profile ?? config.check.profile;

  // Resolve the selection before touching the project: an unknown --rule id is
  // a usage error, not a verification result.
  const adapters = listAdapters();
  const toolCheckIds = [
    ...adapters.map((adapter) => adapter.checkId),
    ...config.customTools.map((tool) => tool.checkId),
  ];
  let selection: Selection;
  try {
    selection = selectRules({
      rules: listRules(),
      profile,
      only: options.rules,
      ruleConfig: config.check.rules,
      customCheckIds: config.customChecks.map((check) => check.checkId),
      toolCheckIds,
      safeMode: options.safeMode,
    });
  } catch (error) {
    if (error instanceof UnknownRuleError) {
      streams.stderr.write(
        `rvt check: unknown rule "${error.ruleId}"\nKnown rules: ${error.known.join(", ")}\n`,
      );
      return EXIT_INCOMPLETE;
    }
    throw error;
  }

  const toolSelection: ToolSelection = selectTools({
    adapters,
    profile,
    tools: config.tools,
    only: options.rules,
    safeMode: options.safeMode,
  });

  const customSelection: CustomSelection = selectCustomChecks({
    checks: config.customChecks,
    profile,
    only: options.rules,
    noCustom: options.noCustom,
    safeMode: options.safeMode,
  });

  const customToolSelection: CustomToolSelection = selectCustomTools({
    tools: config.customTools,
    profile,
    noCustom: options.noCustom,
    only: options.rules,
    safeMode: options.safeMode,
  });

  const detection = await detectStack(options.root, { ignore });
  if (!detection.ok) {
    streams.stderr.write(`rvt check: ${detection.message}\n${detection.hint}\n`);
    return EXIT_INCOMPLETE;
  }
  const { stack } = detection;

  const startedAt = new Date().toISOString();
  const startMs = performance.now();
  const runs: RuleRun[] = [];
  for (const rule of selection.selected) {
    const ruleStartMs = performance.now();
    try {
      const outcome = await rule.run({ root: stack.root, stack, ignore });
      runs.push({ rule, outcome, durationMs: elapsedMs(ruleStartMs) });
    } catch (error) {
      streams.stderr.write(`rvt check: ${rule.id} failed: ${errorMessage(error)}\n`);
      return EXIT_INCOMPLETE;
    }
  }

  // Tools, custom checks and custom tools run after the built-in rules, with
  // SIGINT wired to the process tree so an interrupted run is killed and
  // reported, not left running.
  let toolResult: ExecuteToolsResult = { runs: [], requiredChecks: [], interrupted: false };
  let customResult: ExecuteCustomChecksResult = { runs: [], interrupted: false };
  let customToolResult: ExecuteCustomToolsResult = { runs: [], interrupted: false };
  if (
    toolSelection.tools.length > 0 ||
    customSelection.checks.length > 0 ||
    customToolSelection.tools.length > 0
  ) {
    const controller = new AbortController();
    const onSigint = (): void => controller.abort();
    process.once("SIGINT", onSigint);
    try {
      if (toolSelection.tools.length > 0) {
        toolResult = await executeTools({
          root: stack.root,
          stack,
          config,
          adapters: toolSelection.tools,
          signal: controller.signal,
        });
      }
      if (customSelection.checks.length > 0) {
        customResult = await executeCustomChecks({
          root: stack.root,
          checks: customSelection.checks,
          packageManager: stack.packageManagers[0]?.name ?? "npm",
          signal: controller.signal,
        });
      }
      if (customToolSelection.tools.length > 0) {
        customToolResult = await executeCustomTools({
          root: stack.root,
          tools: customToolSelection.tools,
          signal: controller.signal,
        });
      }
    } finally {
      process.removeListener("SIGINT", onSigint);
    }
  }

  const envelope = assembleReport({
    rvtVersion: options.rvtVersion,
    root: stack.root,
    stack,
    runs,
    toolRuns: toolResult.runs,
    skippedTools: toolSelection.skippedTools,
    customRuns: customResult.runs,
    skippedCustom: customSelection.skippedCustom,
    customToolRuns: customToolResult.runs,
    skippedCustomTools: customToolSelection.skippedCustomTools,
    requiredChecks: toolResult.requiredChecks,
    startedAt,
    durationMs: elapsedMs(startMs),
    profile: selection.profile,
    skipped: selection.skipped,
    failOn: options.failOn ?? config.check.failOn,
    config: { path: loaded.path, source: loaded.source, hash: null },
    ruleConfig: config.check.rules,
  });

  const report =
    options.format === "json"
      ? renderJson(envelope)
      : options.format === "sarif"
        ? renderSarif(envelope)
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
  // An interrupted run wrote its partial report but cannot claim a verdict.
  return toolResult.interrupted || customResult.interrupted || customToolResult.interrupted
    ? EXIT_INTERRUPTED
    : envelope.run.exitCode;
}

function elapsedMs(startMs: number): number {
  return Math.max(0, Math.round(performance.now() - startMs));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
