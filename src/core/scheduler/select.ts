import type { RuleConfig } from "../../schema/config.js";
import type {
  EffectiveConfig,
  EffectiveCustomCheck,
  EffectiveCustomTool,
} from "../config/defaults.js";
import type { AdapterDefinition } from "../registry/adapters.js";
import { runsInSafeMode } from "../registry/trust.js";
import type { RuleDefinition } from "../registry/types.js";
import type { ProfileName } from "../result/envelope.js";
import type { Origin } from "../result/types.js";

/**
 * What each profile may run: `quick` is built-ins only, `ci` adds
 * tools and CI custom checks, `release` adds release custom checks on top.
 * The registry holds built-ins only until stages 5 and 9, so membership is
 * modelled here as data.
 */
export interface ProfileCapabilities {
  tools: boolean;
  custom: "none" | "ci" | "release";
}

export const PROFILE_CAPABILITIES: Record<ProfileName, ProfileCapabilities> = {
  quick: { tools: false, custom: "none" },
  ci: { tools: true, custom: "ci" },
  release: { tools: true, custom: "release" },
};

/**
 * Rules in the registry are built-ins; tools and custom checks are selected by
 * their own functions below with the same profile capabilities.
 */
const REGISTRY_ORIGIN: Origin = "builtin";

/** True when `profile` runs a check of this origin. */
export function profileIncludes(profile: ProfileName, origin: Origin): boolean {
  const capabilities = PROFILE_CAPABILITIES[profile];
  if (origin === "builtin") {
    return true;
  }
  if (origin === "tool") {
    return capabilities.tools;
  }
  return capabilities.custom !== "none";
}

/** A rule excluded from the run; the report shows it as `skipped` with a reason. */
export interface SkippedRule {
  rule: RuleDefinition;
  reason: string;
}

export interface Selection {
  profile: ProfileName;
  selected: RuleDefinition[];
  skipped: SkippedRule[];
}

export interface SelectRulesInput {
  rules: readonly RuleDefinition[];
  profile: ProfileName;
  /** Repeatable `--rule` ids; empty or absent means no filter. */
  only?: readonly string[];
  /**
   * Per-rule config overrides. `enabled: false` excludes the rule with reason
   * "disabled by config", unless `only` names it: an explicit `--rule` wins.
   */
  ruleConfig?: Readonly<Record<string, RuleConfig>>;
  /** Custom check ids (`custom:<id>`) that `--rule` may name without being unknown. */
  customCheckIds?: readonly string[];
  /** Tool check ids (`tool:<id>`) that `--rule` may name without being unknown. */
  toolCheckIds?: readonly string[];
  /** `--safe-mode`: a check that could execute project code is skipped, whatever else selects it. */
  safeMode?: boolean;
}

/** Raised when `--rule` names an id the registry does not know. */
export class UnknownRuleError extends Error {
  readonly ruleId: string;
  readonly known: readonly string[];

  constructor(ruleId: string, known: readonly string[]) {
    super(`unknown rule "${ruleId}"`);
    this.name = "UnknownRuleError";
    this.ruleId = ruleId;
    this.known = known;
  }
}

/**
 * Splits the registry into the rules to run and the rules excluded by the
 * profile or `--rule`. Nothing is dropped: every excluded rule carries a
 * deterministic reason for the report, in registry order.
 */
export function selectRules(input: SelectRulesInput): Selection {
  const only = input.only ?? [];
  const wanted = only.length > 0 ? new Set(only) : undefined;
  const customIds = input.customCheckIds ?? [];
  const toolIds = input.toolCheckIds ?? [];
  const known = [...input.rules.map((rule) => rule.id), ...customIds, ...toolIds];
  if (wanted !== undefined) {
    for (const id of wanted) {
      if (!known.includes(id)) {
        throw new UnknownRuleError(id, known);
      }
    }
  }

  const selected: RuleDefinition[] = [];
  const skipped: SkippedRule[] = [];
  for (const rule of input.rules) {
    if (input.safeMode === true && !runsInSafeMode("rule")) {
      skipped.push({ rule, reason: "skipped by --safe-mode" });
    } else if (!profileIncludes(input.profile, REGISTRY_ORIGIN)) {
      skipped.push({ rule, reason: `not included in profile "${input.profile}"` });
    } else if (wanted !== undefined) {
      if (wanted.has(rule.id)) {
        selected.push(rule);
      } else {
        skipped.push({ rule, reason: "not selected by --rule" });
      }
    } else if (input.ruleConfig?.[rule.id]?.enabled === false) {
      skipped.push({ rule, reason: "disabled by config" });
    } else {
      selected.push(rule);
    }
  }

  return { profile: input.profile, selected, skipped };
}

/** A tool excluded from the run; the report shows it as `skipped` with a reason. */
export interface SkippedTool {
  adapter: AdapterDefinition;
  reason: string;
}

export interface ToolSelection {
  tools: AdapterDefinition[];
  skippedTools: SkippedTool[];
}

export interface SelectToolsInput {
  adapters: readonly AdapterDefinition[];
  profile: ProfileName;
  /** Effective per-tool settings after the defaults merge. */
  tools: EffectiveConfig["tools"];
  /**
   * Repeatable `--rule` ids. A `tool:<id>` narrows tools to the named ones;
   * when no tool id is named, tools stay profile-driven (unchanged behaviour).
   */
  only?: readonly string[];
  /** `--safe-mode`: skip every adapter, since an adapter spawns its tool. */
  safeMode?: boolean;
}

/**
 * The `tool:<id>` ids named by `--rule`, or undefined when the user named none.
 * Naming a tool narrows the whole tool domain, built-in and custom alike.
 */
function namedToolIds(only: readonly string[] | undefined): Set<string> | undefined {
  const ids = (only ?? []).filter((id) => id.startsWith("tool:"));
  return ids.length > 0 ? new Set(ids) : undefined;
}

/**
 * Splits the adapter registry into the tools to run and the tools excluded by
 * the profile, `--rule`, `tools.<id>.profiles` or activation. Like rules,
 * nothing is dropped: every excluded tool carries a deterministic reason for
 * the report, in registry order.
 */
export function selectTools(input: SelectToolsInput): ToolSelection {
  const tools: AdapterDefinition[] = [];
  const skippedTools: SkippedTool[] = [];
  const wanted = namedToolIds(input.only);

  for (const adapter of input.adapters) {
    const settings = input.tools[adapter.toolId];
    if (input.safeMode === true && !runsInSafeMode("tool")) {
      skippedTools.push({ adapter, reason: "skipped by --safe-mode" });
    } else if (!profileIncludes(input.profile, "tool")) {
      skippedTools.push({ adapter, reason: `not included in profile "${input.profile}"` });
    } else if (wanted !== undefined) {
      if (wanted.has(adapter.checkId)) {
        tools.push(adapter);
      } else {
        skippedTools.push({ adapter, reason: "not selected by --rule" });
      }
    } else if (settings.enabled === "disabled") {
      skippedTools.push({ adapter, reason: "disabled by configuration" });
    } else if (!settings.profiles.includes(input.profile)) {
      skippedTools.push({
        adapter,
        reason: `not included in profile "${input.profile}" by tools.${adapter.toolId}.profiles`,
      });
    } else {
      tools.push(adapter);
    }
  }

  return { tools, skippedTools };
}

/** A custom check excluded from the run; the report shows it as `skipped` with a reason. */
export interface SkippedCustomCheck {
  check: EffectiveCustomCheck;
  reason: string;
}

export interface CustomSelection {
  checks: EffectiveCustomCheck[];
  skippedCustom: SkippedCustomCheck[];
}

export interface SelectCustomChecksInput {
  checks: readonly EffectiveCustomCheck[];
  profile: ProfileName;
  /** Repeatable `--rule` ids (built-in and `custom:<id>`); empty means no filter. */
  only?: readonly string[];
  /** `--no-custom`: skip every custom check, even one named by `--rule`. */
  noCustom?: boolean;
  /** `--safe-mode`: a custom check runs a user command, so it is skipped too. */
  safeMode?: boolean;
}

/**
 * Splits the configured custom checks into the ones to run and the ones
 * excluded, each with a deterministic reason. `quick` never runs them, and
 * `--no-custom` wins over `--rule` because it is an explicit kill switch.
 */
export function selectCustomChecks(input: SelectCustomChecksInput): CustomSelection {
  const only = input.only ?? [];
  const wanted = only.length > 0 ? new Set(only) : undefined;
  const checks: EffectiveCustomCheck[] = [];
  const skippedCustom: SkippedCustomCheck[] = [];

  for (const check of input.checks) {
    if (input.noCustom === true) {
      skippedCustom.push({ check, reason: "disabled by --no-custom" });
    } else if (input.safeMode === true && !runsInSafeMode("custom-check")) {
      skippedCustom.push({ check, reason: "skipped by --safe-mode" });
    } else if (!profileIncludes(input.profile, "custom")) {
      skippedCustom.push({ check, reason: `not included in profile "${input.profile}"` });
    } else if (wanted !== undefined) {
      if (wanted.has(check.checkId)) {
        checks.push(check);
      } else {
        skippedCustom.push({ check, reason: "not selected by --rule" });
      }
    } else if (!check.enabled) {
      skippedCustom.push({ check, reason: "disabled by config" });
    } else if (!check.profiles.includes(input.profile)) {
      skippedCustom.push({
        check,
        reason: `not included in profile "${input.profile}" by customChecks[].profiles`,
      });
    } else {
      checks.push(check);
    }
  }

  return { checks, skippedCustom };
}

/** A custom tool excluded from the run; the report shows it as `skipped` with a reason. */
export interface SkippedCustomTool {
  tool: EffectiveCustomTool;
  reason: string;
}

export interface CustomToolSelection {
  tools: EffectiveCustomTool[];
  skippedCustomTools: SkippedCustomTool[];
}

export interface SelectCustomToolsInput {
  tools: readonly EffectiveCustomTool[];
  profile: ProfileName;
  /** `--no-custom`: skip every user-defined check and tool. */
  noCustom?: boolean;
  /** Repeatable `--rule` ids; a `tool:<id>` narrows custom tools, `--no-custom` still wins. */
  only?: readonly string[];
  /** `--safe-mode`: a custom tool runs a user command, so it is skipped too. */
  safeMode?: boolean;
}

/**
 * Splits the configured custom tools into the ones to run and the ones excluded
 * by the profile, `--no-custom`, `--rule` or the tool's own `profiles`/`enabled`.
 * Custom tools follow the same profile capabilities as built-in tools.
 */
export function selectCustomTools(input: SelectCustomToolsInput): CustomToolSelection {
  const tools: EffectiveCustomTool[] = [];
  const skippedCustomTools: SkippedCustomTool[] = [];
  const wanted = namedToolIds(input.only);

  for (const tool of input.tools) {
    if (input.noCustom === true) {
      skippedCustomTools.push({ tool, reason: "disabled by --no-custom" });
    } else if (input.safeMode === true && !runsInSafeMode("custom-tool")) {
      skippedCustomTools.push({ tool, reason: "skipped by --safe-mode" });
    } else if (!profileIncludes(input.profile, "tool")) {
      skippedCustomTools.push({ tool, reason: `not included in profile "${input.profile}"` });
    } else if (wanted !== undefined) {
      if (wanted.has(tool.checkId)) {
        tools.push(tool);
      } else {
        skippedCustomTools.push({ tool, reason: "not selected by --rule" });
      }
    } else if (!tool.enabled) {
      skippedCustomTools.push({ tool, reason: "disabled by config" });
    } else if (!tool.profiles.includes(input.profile)) {
      skippedCustomTools.push({
        tool,
        reason: `not included in profile "${input.profile}" by customTools[].profiles`,
      });
    } else {
      tools.push(tool);
    }
  }

  return { tools, skippedCustomTools };
}
