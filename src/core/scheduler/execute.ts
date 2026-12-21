import { runProcess } from "../../process/exec.js";
import type { EffectiveConfig } from "../config/defaults.js";
import type { AdapterContext, AdapterDefinition } from "../registry/adapters.js";
import { inspectTools, type ToolReport } from "../registry/tools.js";
import type { CheckExecution, ToolInfo } from "../result/types.js";
import type { StackModel } from "../stack/model.js";

/** One tool check, ready for report assembly. */
export interface ToolRun {
  adapter: AdapterDefinition;
  execution: CheckExecution;
}

export interface ExecuteToolsInput {
  /** Absolute, normalized repository root; also the process working directory. */
  root: string;
  stack: StackModel;
  config: EffectiveConfig;
  /** Tools selected for this profile, in registry order. */
  adapters: readonly AdapterDefinition[];
  /** Environment used only for PATH/PATHEXT resolution; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Platform override for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** SIGINT/cancellation: kills the tool process tree and reports an interrupted run. */
  signal?: AbortSignal;
}

export interface ExecuteToolsResult {
  runs: ToolRun[];
  /** Check ids that must succeed; a required tool that did not answer makes the run incomplete. */
  requiredChecks: string[];
  /** True when a tool run was aborted; the CLI then exits 130. */
  interrupted: boolean;
}

/** Longest reason recorded in the report; the contract has no separate hint field. */
const MAX_REASON_LENGTH = 500;

/**
 * Runs every selected tool once at the repository root and maps the outcome to
 * a contract-v1 check. A tool never writes to the project tree, runs in
 * parallel or retries: one invocation, one honest status with a reason.
 */
export async function executeTools(input: ExecuteToolsInput): Promise<ExecuteToolsResult> {
  if (input.adapters.length === 0) {
    return { runs: [], requiredChecks: [], interrupted: false };
  }

  // One discovery for every adapter: PATH resolution and the version probe run
  // once, even when several adapters integrate the same tool.
  const reports = await inspectTools({
    root: input.root,
    config: input.config,
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.platform === undefined ? {} : { platform: input.platform }),
  });
  const byToolId = new Map(reports.map((report) => [report.id, report]));

  const runs: ToolRun[] = [];
  const requiredChecks: string[] = [];
  let interrupted = false;

  for (const adapter of input.adapters) {
    const report = byToolId.get(adapter.toolId);
    const startedMs = performance.now();
    const outcome = await executeAdapter(adapter, report, input);
    runs.push({
      adapter,
      execution: { ...outcome.execution, durationMs: elapsedMs(startedMs) },
    });
    if (outcome.interrupted) {
      interrupted = true;
    }
    // An excluded or disabled required tool never reaches this loop, so quick
    // stays usable without Knip; a selected required tool is always enforced.
    if (report?.activation === "required") {
      requiredChecks.push(adapter.checkId);
    }
  }

  return { runs, requiredChecks, interrupted };
}

interface AdapterOutcome {
  execution: Omit<CheckExecution, "durationMs">;
  interrupted: boolean;
}

async function executeAdapter(
  adapter: AdapterDefinition,
  report: ToolReport | undefined,
  input: ExecuteToolsInput,
): Promise<AdapterOutcome> {
  if (report === undefined || report.status === "skipped") {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "skipped",
      scope: { type: "repository" },
      reason: report?.reason ?? "disabled by configuration",
      findings: [],
    });
  }

  const tool = toolInfo(adapter, report);

  if (report.status !== "available") {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "unavailable",
      scope: { type: "repository" },
      reason: bounded([report.reason, report.hint].filter(nonEmpty).join(" ")),
      findings: [],
      tool,
    });
  }

  if (!adapter.applicability(input.stack)) {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "not_applicable",
      scope: { type: "repository" },
      reason: `${adapter.displayName} does not apply to the detected stack`,
      findings: [],
      tool,
    });
  }

  // `available` is built with both values; guard instead of asserting so a
  // future discovery change cannot turn into a crash or an untyped invocation.
  if (report.path === null || report.version === null) {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "unavailable",
      scope: { type: "repository" },
      reason: `${adapter.displayName} was reported available without an executable path or version`,
      findings: [],
      tool,
    });
  }

  const context: AdapterContext = {
    root: input.root,
    stack: input.stack,
    tool: { id: adapter.toolId, path: report.path, version: report.version },
    timeoutMs: input.config.tools[adapter.toolId].timeoutMs,
    config: input.config,
  };
  const spec = adapter.buildInvocation(context);
  const processResult = await runProcess(
    input.signal === undefined ? spec : { ...spec, signal: input.signal },
  );
  const parsed = adapter.parse({
    stdout: processResult.stdout,
    stderr: processResult.stderr,
    process: processResult,
  });
  const interrupted = !processResult.ok && processResult.code === "RVT_PROCESS_INTERRUPTED";

  if (!parsed.ok) {
    return {
      execution: {
        checkId: adapter.checkId,
        kind: "tool",
        status: "error",
        scope: { type: "repository" },
        reason: bounded(`${parsed.code}: ${parsed.message}`),
        findings: [],
        tool,
      },
      interrupted,
    };
  }

  if (parsed.findings.length > 0) {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "failed",
      scope: { type: "repository" },
      findings: parsed.findings,
      tool,
    });
  }

  // A note means the tool ran but could not evaluate: never a silent pass.
  if (parsed.note !== undefined && parsed.note.trim() !== "") {
    return outcome({
      checkId: adapter.checkId,
      kind: "tool",
      status: "unavailable",
      scope: { type: "repository" },
      reason: bounded(parsed.note),
      findings: [],
      tool,
    });
  }

  return outcome({
    checkId: adapter.checkId,
    kind: "tool",
    status: "passed",
    scope: { type: "repository" },
    findings: [],
    tool,
  });
}

/** Adds the fixed fields every adapter outcome shares. */
function outcome(execution: Omit<CheckExecution, "durationMs">): AdapterOutcome {
  return { execution, interrupted: false };
}

/** Tool metadata; version and database info are recorded whenever discovery learned them. */
function toolInfo(adapter: AdapterDefinition, report: ToolReport): ToolInfo {
  const info: ToolInfo =
    report.version === null
      ? { name: adapter.toolId }
      : { name: adapter.toolId, version: report.version };
  return report.database === undefined ? info : { ...info, database: report.database };
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "";
}

/** Reasons are shown in the report; keep them bounded without splitting a surrogate pair. */
function bounded(text: string): string {
  const characters = Array.from(text.trim());
  return characters.length <= MAX_REASON_LENGTH
    ? characters.join("")
    : `${characters.slice(0, MAX_REASON_LENGTH - 1).join("")}…`;
}

function elapsedMs(startMs: number): number {
  return Math.max(0, Math.round(performance.now() - startMs));
}
