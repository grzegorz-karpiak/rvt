import type { ConfigFile, RuleConfig } from "../../schema/config.js";
import { DEFAULT_FAIL_ON, type ProfileName } from "../result/envelope.js";
import type { Severity } from "../result/types.js";

/** Profile used when neither the config file nor a CLI flag selects one. */
export const DEFAULT_PROFILE: ProfileName = "quick";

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
}

/** Fresh defaults per call: callers may mutate the result without leaking state. */
export function defaultConfig(): EffectiveConfig {
  return {
    ignore: { paths: [] },
    check: { profile: DEFAULT_PROFILE, failOn: DEFAULT_FAIL_ON, rules: {} },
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

  return effective;
}
