import type {
  ConfigFile,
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

/** Timeout of one external tool run when the config does not set one (5 minutes). */
export const DEFAULT_TOOL_TIMEOUT_MS = 300_000;

/** Timeout of one Trivy run when the config does not set one (10 minutes: a scan with a DB is slow). */
export const DEFAULT_TRIVY_TIMEOUT_MS = 600_000;

/** Activation after the boolean aliases are resolved. */
export type ToolActivation = "auto" | "required" | "disabled";

/** Effective settings of one external tool. */
export interface EffectiveToolConfig {
  /** `enabled` from the file: `true` became `required`, `false` became `disabled`. */
  enabled: ToolActivation;
  /** Executable path relative to the project root, or null to resolve through PATH. */
  path: string | null;
  profiles: ProfileName[];
  timeoutMs: number;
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
  tools: { knip: EffectiveToolConfig; trivy: EffectiveToolConfig };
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
    },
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

  return effective;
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
