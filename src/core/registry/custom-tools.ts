import type { EffectiveCustomTool } from "../config/defaults.js";
import { parseRvtJson } from "../result/parse-rvt-json.js";
import { parseSarif } from "../result/parse-sarif.js";
import type { CheckExecution } from "../result/types.js";
import { boundedReason, runCustomCommand } from "./custom.js";

/** One custom tool outcome, ready for report assembly. */
export interface CustomToolRun {
  execution: CheckExecution;
  interrupted: boolean;
}

export interface ExecuteCustomToolsInput {
  /** Absolute, normalized repository root; custom `cwd` values resolve against it. */
  root: string;
  tools: readonly EffectiveCustomTool[];
  /** SIGINT/cancellation: kills the child tree and reports an interrupted run. */
  signal?: AbortSignal;
  /** Ambient environment; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export interface ExecuteCustomToolsResult {
  runs: CustomToolRun[];
  interrupted: boolean;
}

/**
 * Runs every selected custom tool once, sequentially, through the bounded
 * executor. A custom tool is trusted local code; its output is parsed as the
 * declared format and never reported as a silent pass.
 */
export async function executeCustomTools(
  input: ExecuteCustomToolsInput,
): Promise<ExecuteCustomToolsResult> {
  const runs: CustomToolRun[] = [];
  let interrupted = false;

  for (const tool of input.tools) {
    const startedMs = performance.now();
    const outcome = await executeTool(tool, input);
    runs.push({
      execution: { ...outcome.execution, durationMs: elapsedMs(startedMs) },
      interrupted: outcome.interrupted,
    });
    if (outcome.interrupted) {
      interrupted = true;
    }
  }

  return { runs, interrupted };
}

interface ToolOutcome {
  execution: Omit<CheckExecution, "durationMs">;
  interrupted: boolean;
}

async function executeTool(
  tool: EffectiveCustomTool,
  input: ExecuteCustomToolsInput,
): Promise<ToolOutcome> {
  const base = {
    checkId: tool.checkId,
    kind: "tool" as const,
    scope: { type: "repository" as const },
  } satisfies Pick<CheckExecution, "checkId" | "kind" | "scope">;

  if (!tool.enabled) {
    return {
      execution: { ...base, status: "skipped", reason: "disabled by configuration", findings: [] },
      interrupted: false,
    };
  }

  const run = await runCustomCommand({
    root: input.root,
    cwd: tool.cwd,
    env: tool.env,
    command: tool.command,
    packageScript: null,
    timeoutMs: tool.timeoutMs,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.env === undefined ? {} : { ambientEnv: input.env }),
  });

  if (!run.ok) {
    return errorOutcome(base, run.reason, run.interrupted);
  }

  if (tool.output === "sarif") {
    const parsed = parseSarif({
      text: run.stdout,
      checkId: tool.checkId,
      secrets: run.secrets,
    });
    if (!parsed.ok) {
      return errorOutcome(base, `${parsed.code}: ${parsed.message}`, false);
    }
    return outcome(base, parsed.findings, run.exitCode);
  }

  const parsed = parseRvtJson({
    stdout: run.stdout,
    checkId: tool.checkId,
    secrets: run.secrets,
    defaultSeverity: tool.severity,
    sourceType: "tool",
    sourceId: tool.id,
  });
  if (!parsed.ok) {
    return errorOutcome(base, `${parsed.code}: ${parsed.message}`, false);
  }
  return outcome(base, parsed.findings, run.exitCode);
}

/**
 * Findings are the scanner's answer, so they fail the check even on exit 0.
 * No findings with a non-zero exit is an error: the scanner did not answer.
 */
function outcome(
  base: Pick<CheckExecution, "checkId" | "kind" | "scope">,
  findings: CheckExecution["findings"],
  exitCode: number | null,
): ToolOutcome {
  if (findings.length > 0) {
    return {
      execution: { ...base, status: "failed", findings },
      interrupted: false,
    };
  }
  if (exitCode !== 0) {
    return errorOutcome(base, `scanner exited with code ${exitCode ?? "null"}`, false);
  }
  return {
    execution: { ...base, status: "passed", findings: [] },
    interrupted: false,
  };
}

function errorOutcome(
  base: Pick<CheckExecution, "checkId" | "kind" | "scope">,
  reason: string,
  interrupted: boolean,
): ToolOutcome {
  return {
    execution: { ...base, status: "error", reason: boundedReason(reason), findings: [] },
    interrupted,
  };
}

function elapsedMs(startMs: number): number {
  return Math.max(0, Math.round(performance.now() - startMs));
}
