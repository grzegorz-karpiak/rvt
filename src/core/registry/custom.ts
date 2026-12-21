import path from "node:path";
import type { EffectiveCustomCheck, EffectiveCustomEnv } from "../config/defaults.js";
import { exitCodeFinding, parseRvtJson } from "../result/parse-rvt-json.js";
import type { CheckExecution } from "../result/types.js";
import { runProcess, type ProcessSpec } from "../../process/exec.js";
import { redactExcerpt, sensitiveEnvValues } from "../../process/redact.js";

/** Byte caps for one custom check: a RVT JSON payload may be large, an error dump may not. */
export const CUSTOM_STDOUT_LIMIT_BYTES = 8 * 1024 * 1024;
export const CUSTOM_STDERR_LIMIT_BYTES = 1024 * 1024;

/** Longest reason recorded in the report; the contract has no separate hint field. */
const MAX_REASON_LENGTH = 500;

/** Characters of redacted stderr kept in a failure message. */
const STDERR_EXCERPT_LENGTH = 200;

/**
 * Variables always passed in `allowlist` mode: without them an executable
 * cannot be resolved or a runtime cannot find its temp directory. Values are
 * forwarded, never inspected.
 */
const MINIMAL_ENV_NAMES: readonly string[] = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
];

/** One configured custom check, ready to run. */
export type CustomCheckDefinition = EffectiveCustomCheck;

/** One custom check outcome, ready for report assembly. */
export interface CustomCheckRun {
  execution: CheckExecution;
  interrupted: boolean;
}

export interface ExecuteCustomChecksInput {
  /** Absolute, normalized repository root; custom `cwd` values resolve against it. */
  root: string;
  checks: readonly CustomCheckDefinition[];
  /** Package manager used for `packageScript`; defaults to npm. */
  packageManager?: string;
  /** SIGINT/cancellation: kills the child tree and reports an interrupted run. */
  signal?: AbortSignal;
  /** Ambient environment; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export interface ExecuteCustomChecksResult {
  runs: CustomCheckRun[];
  interrupted: boolean;
}

/**
 * Runs every selected custom check once, sequentially, through the bounded
 * process executor. A custom check is trusted local code: RVT bounds its
 * output, timeout and working directory, but does not sandbox it.
 */
export async function executeCustomChecks(
  input: ExecuteCustomChecksInput,
): Promise<ExecuteCustomChecksResult> {
  const runs: CustomCheckRun[] = [];
  let interrupted = false;

  for (const check of input.checks) {
    const startedMs = performance.now();
    const outcome = await executeCheck(check, input);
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

interface CheckOutcome {
  execution: Omit<CheckExecution, "durationMs">;
  interrupted: boolean;
}

/**
 * The executable and arguments of one check: command mode is literal,
 * package-script mode delegates to the detected package manager (`run <script>`).
 */
export function customInvocation(
  check: Pick<EffectiveCustomCheck, "command" | "packageScript">,
  packageManager = "npm",
): { command: string; args: string[] } {
  if (check.command !== null) {
    return { command: check.command.command, args: [...check.command.args] };
  }
  return { command: packageManager, args: ["run", check.packageScript ?? ""] };
}

async function executeCheck(
  check: CustomCheckDefinition,
  input: ExecuteCustomChecksInput,
): Promise<CheckOutcome> {
  const base = {
    checkId: check.checkId,
    kind: "custom" as const,
    scope: { type: "repository" as const },
  } satisfies Pick<CheckExecution, "checkId" | "kind" | "scope">;

  if (!check.enabled) {
    return {
      execution: { ...base, status: "skipped", reason: "disabled by configuration", findings: [] },
      interrupted: false,
    };
  }

  const run = await runCustomCommand({
    root: input.root,
    cwd: check.cwd,
    env: check.env,
    command: check.command,
    packageScript: check.packageScript,
    timeoutMs: check.timeoutMs,
    ...(input.packageManager === undefined ? {} : { packageManager: input.packageManager }),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    ...(input.env === undefined ? {} : { ambientEnv: input.env }),
  });

  if (!run.ok) {
    return {
      ...error(base, run.reason),
      interrupted: run.interrupted,
    };
  }

  if (check.output === "exit-code") {
    if (run.exitCode === 0) {
      return { execution: { ...base, status: "passed", findings: [] }, interrupted: false };
    }
    const finding = exitCodeFinding({
      checkId: check.checkId,
      exitCode: run.exitCode,
      signal: run.signal,
      severity: check.severity,
      ...(run.stderr.trim() === ""
        ? {}
        : { stderrExcerpt: stderrExcerpt(run.stderr, run.secrets) }),
    });
    return {
      execution: { ...base, status: "failed", findings: [finding] },
      interrupted: false,
    };
  }

  const parsed = parseRvtJson({
    stdout: run.stdout,
    checkId: check.checkId,
    secrets: run.secrets,
    defaultSeverity: check.severity,
  });
  if (!parsed.ok) {
    const exit = run.exitCode === null ? "" : ` (command exited with code ${run.exitCode})`;
    return error(base, `${parsed.code}: ${parsed.message}${exit}`);
  }

  if (parsed.findings.length > 0) {
    return {
      execution: { ...base, status: "failed", findings: parsed.findings },
      interrupted: false,
    };
  }

  // A valid empty payload with a non-zero exit is still a failure: the command
  // said something went wrong even though it reported no finding.
  if (run.exitCode !== 0) {
    return {
      execution: {
        ...base,
        status: "failed",
        findings: [
          exitCodeFinding({
            checkId: check.checkId,
            exitCode: run.exitCode,
            signal: run.signal,
            severity: check.severity,
            ...(run.stderr.trim() === ""
              ? {}
              : { stderrExcerpt: stderrExcerpt(run.stderr, run.secrets) }),
          }),
        ],
      },
      interrupted: false,
    };
  }

  return { execution: { ...base, status: "passed", findings: [] }, interrupted: false };
}

/** What one bounded custom command produced, or why it produced nothing trustworthy. */
export interface RunCustomCommandInput {
  /** Absolute, normalized repository root. */
  root: string;
  /** Raw `cwd` from the config; resolved against the root and confined to it. */
  cwd: string;
  env: EffectiveCustomEnv;
  command: { command: string; args: string[] } | null;
  packageScript: string | null;
  timeoutMs: number;
  /** Package manager used for `packageScript`; defaults to npm. */
  packageManager?: string;
  signal?: AbortSignal;
  /** Ambient environment; defaults to `process.env`. */
  ambientEnv?: NodeJS.ProcessEnv;
}

export type RunCustomCommandResult =
  | {
      ok: true;
      stdout: string;
      stderr: string;
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      /** Literal secret values found in the environment, for redaction. */
      secrets: string[];
    }
  | {
      ok: false;
      reason: string;
      interrupted: boolean;
      /** Literal secret values found in the environment, for redaction. */
      secrets: string[];
    };

/**
 * Runs one custom command through the bounded executor. Shared by custom checks
 * and custom tools: both resolve `cwd` against the root, build the same
 * environments and never use a shell for a literal command.
 */
export async function runCustomCommand(
  input: RunCustomCommandInput,
): Promise<RunCustomCommandResult> {
  const cwd = path.resolve(input.root, input.cwd);
  if (!isInsideRoot(input.root, cwd)) {
    return {
      ok: false,
      reason: `working directory "${input.cwd}" escapes the project root`,
      interrupted: false,
      secrets: [],
    };
  }

  if (input.command === null && input.packageScript === null) {
    return {
      ok: false,
      reason: "the check has neither a command nor a package script",
      interrupted: false,
      secrets: [],
    };
  }

  const environment = buildEnvironment(input.env, input.ambientEnv ?? process.env);
  const secrets = sensitiveEnvValues(environment);
  const invocation = customInvocation(input, input.packageManager);
  const spec: ProcessSpec = {
    command: invocation.command,
    args: invocation.args,
    cwd,
    env: environment,
    // The child sees exactly this environment: inherit is a snapshot of the
    // ambient one, allowlist is a strict subset of it.
    envMode: "replace",
    timeoutMs: input.timeoutMs,
    maxStdoutBytes: CUSTOM_STDOUT_LIMIT_BYTES,
    maxStderrBytes: CUSTOM_STDERR_LIMIT_BYTES,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  };

  const result = await runProcess(spec);
  if (!result.ok) {
    return {
      ok: false,
      reason: `${result.code}: ${result.message}`,
      interrupted: result.code === "RVT_PROCESS_INTERRUPTED",
      secrets,
    };
  }

  return {
    ok: true,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    signal: result.signal,
    secrets,
  };
}

/**
 * Builds the child environment. `inherit` forwards the current environment plus
 * overrides; `allowlist` passes a minimal platform set plus the allowed names
 * and overrides, and nothing else.
 */
function buildEnvironment(
  config: EffectiveCustomEnv,
  ambient: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (config.mode === "inherit") {
    return { ...ambient, ...config.set };
  }

  const wanted = new Set([...MINIMAL_ENV_NAMES, ...config.allow].map((name) => name.toUpperCase()));
  const values: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(ambient)) {
    if (value !== undefined && wanted.has(name.toUpperCase())) {
      values[name] = value;
    }
  }
  return { ...values, ...config.set };
}

/** Redacted, single-line, bounded tail of stderr for a failure message. */
function stderrExcerpt(stderr: string, secrets: Iterable<string>): string {
  return redactExcerpt(stderr, STDERR_EXCERPT_LENGTH, { secrets }).text.replace(/\s+/g, " ").trim();
}

function error(
  base: Pick<CheckExecution, "checkId" | "kind" | "scope">,
  reason: string,
): { execution: Omit<CheckExecution, "durationMs">; interrupted: boolean } {
  return {
    execution: { ...base, status: "error", reason: boundedReason(reason), findings: [] },
    interrupted: false,
  };
}

/** Reasons are shown in the report; keep them bounded without splitting a surrogate pair. */
export function boundedReason(text: string): string {
  const characters = Array.from(text.trim());
  return characters.length <= MAX_REASON_LENGTH
    ? characters.join("")
    : `${characters.slice(0, MAX_REASON_LENGTH - 1).join("")}…`;
}

/** True when `candidate` is the root itself or below it (no symlink resolution). */
function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  );
}

function elapsedMs(startMs: number): number {
  return Math.max(0, Math.round(performance.now() - startMs));
}
