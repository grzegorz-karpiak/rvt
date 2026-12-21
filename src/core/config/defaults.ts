import type {
  ConfigFile,
  CustomCheckConfig,
  CustomToolConfig,
  RuleConfig,
  ToolActivation as ToolActivationInput,
} from "../../schema/config.js";
import { DEFAULT_FAIL_ON, type ProfileName } from "../result/envelope.js";
import type { Severity } from "../result/types.js";

/** Profile used when neither the config file nor a CLI flag selects one. */
export const DEFAULT_PROFILE: ProfileName = "quick";

/** Profiles that include Knip when neither the config nor a CLI flag narrows them. */
export const DEFAULT_KNIP_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Profiles that include Trivy when neither the config nor a CLI flag narrows them. */
export const DEFAULT_TRIVY_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Profiles that include actionlint when neither the config nor a CLI flag narrows them. */
export const DEFAULT_ACTIONLINT_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Profiles that include zizmor when neither the config nor a CLI flag narrows them. */
export const DEFAULT_ZIZMOR_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Timeout of one external tool run when the config does not set one (5 minutes). */
export const DEFAULT_TOOL_TIMEOUT_MS = 300_000;

/** Timeout of one Trivy run when the config does not set one (10 minutes: a scan with a DB is slow). */
export const DEFAULT_TRIVY_TIMEOUT_MS = 600_000;

/** Profiles that include custom checks when the check does not narrow them. */
export const DEFAULT_CUSTOM_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Timeout of one custom check when the config does not set one (2 minutes). */
export const DEFAULT_CUSTOM_TIMEOUT_MS = 120_000;

/** Severity of the generic finding an `exit-code` custom check reports on failure. */
export const DEFAULT_CUSTOM_SEVERITY: Severity = "high";

/** Profiles that include custom tools when the tool does not narrow them. */
export const DEFAULT_CUSTOM_TOOL_PROFILES: readonly ProfileName[] = ["ci", "release"];

/** Timeout of one custom tool run when the config does not set one (2 minutes). */
export const DEFAULT_CUSTOM_TOOL_TIMEOUT_MS = 120_000;

/** Activation after the boolean aliases are resolved. */
export type ToolActivation = "auto" | "required" | "disabled";

/** How a custom check builds its child environment after the defaults merge. */
export interface EffectiveCustomEnv {
  mode: "inherit" | "allowlist";
  allow: string[];
  set: Record<string, string>;
}

/** One custom check with every default resolved; consumers never re-implement a fallback. */
export interface EffectiveCustomCheck {
  /** Raw id from the config, e.g. "lint". */
  id: string;
  /** Report id, e.g. "custom:lint". */
  checkId: string;
  enabled: boolean;
  profiles: ProfileName[];
  command: { command: string; args: string[] } | null;
  packageScript: string | null;
  /** Root-relative working directory, "." when unset. */
  cwd: string;
  env: EffectiveCustomEnv;
  timeoutMs: number;
  output: "rvt-json" | "exit-code";
  severity: Severity;
}

/** One user-declared external scanner with every default resolved. */
export interface EffectiveCustomTool {
  /** Raw id from the config, e.g. "scanner". */
  id: string;
  /** Report id, e.g. "tool:scanner". */
  checkId: string;
  enabled: boolean;
  profiles: ProfileName[];
  command: { command: string; args: string[] };
  /** Root-relative working directory, "." when unset. */
  cwd: string;
  env: EffectiveCustomEnv;
  timeoutMs: number;
  output: "rvt-json" | "sarif";
  severity: Severity;
}

/** Effective settings of one external tool. */
export interface EffectiveToolConfig {
  /** `enabled` from the file: `true` became `required`, `false` became `disabled`. */
  enabled: ToolActivation;
  /** Executable path relative to the project root, or null to resolve through PATH. */
  path: string | null;
  profiles: ProfileName[];
  timeoutMs: number;
}

/** zizmor additionally decides between its offline default and the online opt-in. */
export interface EffectiveZizmorConfig extends EffectiveToolConfig {
  /** Network access: false (default) passes `--offline`. The token is inherited, never configured. */
  online: boolean;
}

/**
 * The effective configuration after the defaults merge: every field is
 * defined, so consumers never re-implement a fallback.
 */
export interface EffectiveConfig {
  ignore: { paths: string[] };
  check: {
    profile: ProfileName;
    failOn: Severity;
    rules: Record<string, RuleConfig>;
  };
  tools: {
    knip: EffectiveToolConfig;
    trivy: EffectiveToolConfig;
    actionlint: EffectiveToolConfig;
    zizmor: EffectiveZizmorConfig;
  };
  /** Config order is preserved; the report sorts by check id. */
  customChecks: EffectiveCustomCheck[];
  /** Config order is preserved; the report sorts by check id. */
  customTools: EffectiveCustomTool[];
}

/** Fresh defaults per call: callers may mutate the result without leaking state. */
export function defaultConfig(): EffectiveConfig {
  return {
    ignore: { paths: [] },
    check: { profile: DEFAULT_PROFILE, failOn: DEFAULT_FAIL_ON, rules: {} },
    tools: {
      knip: {
        enabled: "auto",
        path: null,
        profiles: [...DEFAULT_KNIP_PROFILES],
        timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
      },
      trivy: {
        enabled: "auto",
        path: null,
        profiles: [...DEFAULT_TRIVY_PROFILES],
        timeoutMs: DEFAULT_TRIVY_TIMEOUT_MS,
      },
      actionlint: {
        enabled: "auto",
        path: null,
        profiles: [...DEFAULT_ACTIONLINT_PROFILES],
        timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
      },
      zizmor: {
        enabled: "auto",
        path: null,
        profiles: [...DEFAULT_ZIZMOR_PROFILES],
        timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
        online: false,
      },
    },
    customChecks: [],
    customTools: [],
  };
}

/**
 * Built-in defaults overlaid with the validated file config. The file wins over
 * the defaults; explicit CLI flags are resolved on top of this by the caller.
 */
export function mergeConfig(file: ConfigFile): EffectiveConfig {
  const effective = defaultConfig();

  const ignorePaths = file.ignore?.paths;
  if (ignorePaths !== undefined) {
    effective.ignore.paths = [...ignorePaths];
  }

  const check = file.check;
  if (check?.profile !== undefined) {
    effective.check.profile = check.profile;
  }
  if (check?.failOn !== undefined) {
    effective.check.failOn = check.failOn;
  }
  for (const [ruleId, rule] of Object.entries(check?.rules ?? {})) {
    effective.check.rules[ruleId] = { ...rule };
  }

  mergeToolConfig(effective.tools.knip, file.tools?.knip);
  mergeToolConfig(effective.tools.trivy, file.tools?.trivy);
  mergeToolConfig(effective.tools.actionlint, file.tools?.actionlint);
  mergeToolConfig(effective.tools.zizmor, file.tools?.zizmor);
  if (file.tools?.zizmor?.online !== undefined) {
    effective.tools.zizmor.online = file.tools.zizmor.online;
  }

  effective.customChecks = (file.customChecks ?? []).map(toEffectiveCustomCheck);
  effective.customTools = (file.customTools ?? []).map(toEffectiveCustomTool);

  return effective;
}

/** One custom check from the validated file with every default filled in. */
function toEffectiveCustomCheck(check: CustomCheckConfig): EffectiveCustomCheck {
  return {
    id: check.id,
    checkId: `custom:${check.id}`,
    enabled: check.enabled ?? true,
    profiles: [...(check.profiles ?? DEFAULT_CUSTOM_PROFILES)],
    command:
      check.command === undefined
        ? null
        : { command: check.command.command, args: [...(check.command.args ?? [])] },
    packageScript: check.packageScript ?? null,
    cwd: check.cwd ?? ".",
    env: {
      mode: check.env?.mode ?? "inherit",
      allow: [...(check.env?.allow ?? [])],
      set: { ...(check.env?.set ?? {}) },
    },
    timeoutMs: check.timeoutMs ?? DEFAULT_CUSTOM_TIMEOUT_MS,
    output: check.output ?? "exit-code",
    severity: check.severity ?? DEFAULT_CUSTOM_SEVERITY,
  };
}

/** One tool section overlaid on its effective defaults; both tools share the same fields. */
function mergeToolConfig(
  target: EffectiveToolConfig,
  file:
    | { enabled?: ToolActivationInput; path?: string; profiles?: ProfileName[]; timeoutMs?: number }
    | undefined,
): void {
  if (file?.enabled !== undefined) {
    target.enabled = normalizeActivation(file.enabled);
  }
  if (file?.path !== undefined) {
    target.path = file.path;
  }
  if (file?.profiles !== undefined) {
    target.profiles = [...file.profiles];
  }
  if (file?.timeoutMs !== undefined) {
    target.timeoutMs = file.timeoutMs;
  }
}

/** One custom tool from the validated file with every default filled in. */
function toEffectiveCustomTool(tool: CustomToolConfig): EffectiveCustomTool {
  return {
    id: tool.id,
    checkId: `tool:${tool.id}`,
    enabled: tool.enabled ?? true,
    profiles: [...(tool.profiles ?? DEFAULT_CUSTOM_TOOL_PROFILES)],
    command: { command: tool.command.command, args: [...(tool.command.args ?? [])] },
    cwd: tool.cwd ?? ".",
    env: {
      mode: tool.env?.mode ?? "inherit",
      allow: [...(tool.env?.allow ?? [])],
      set: { ...(tool.env?.set ?? {}) },
    },
    timeoutMs: tool.timeoutMs ?? DEFAULT_CUSTOM_TOOL_TIMEOUT_MS,
    output: tool.output,
    severity: tool.severity ?? DEFAULT_CUSTOM_SEVERITY,
  };
}

/** The boolean aliases from the file become the explicit activation values. */
function normalizeActivation(value: ToolActivationInput): ToolActivation {
  if (value === true) {
    return "required";
  }
  if (value === false) {
    return "disabled";
  }
  return value;
}
