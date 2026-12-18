import type { RuleConfig } from "../../schema/config.js";
import type { EffectiveConfig } from "../config/defaults.js";
import type { AdapterDefinition } from "../registry/adapters.js";
import type { RuleDefinition } from "../registry/types.js";
import type { ProfileName } from "../result/envelope.js";
import type { Origin } from "../result/types.js";

/**
 * What each profile may run (D-104): `quick` is built-ins only, `ci` adds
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
 * Every registry rule is a built-in today. When tool and custom checks arrive
 * (stages 5 and 9), `RuleDefinition` gains an origin and this constant becomes
 * a lookup on the rule.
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
  if (wanted !== undefined) {
    for (const id of wanted) {
      if (!input.rules.some((rule) => rule.id === id)) {
        throw new UnknownRuleError(
          id,
          input.rules.map((rule) => rule.id),
        );
      }
    }
  }

  const selected: RuleDefinition[] = [];
  const skipped: SkippedRule[] = [];
  for (const rule of input.rules) {
    if (!profileIncludes(input.profile, REGISTRY_ORIGIN)) {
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
}

/**
 * Splits the adapter registry into the tools to run and the tools excluded by
 * the profile, `tools.<id>.profiles` or activation. Like rules, nothing is
 * dropped: every excluded tool carries a deterministic reason for the report,
 * in registry order.
 */
export function selectTools(input: SelectToolsInput): ToolSelection {
  const tools: AdapterDefinition[] = [];
  const skippedTools: SkippedTool[] = [];

  for (const adapter of input.adapters) {
    const settings = input.tools[adapter.toolId];
    if (!profileIncludes(input.profile, "tool")) {
      skippedTools.push({ adapter, reason: `not included in profile "${input.profile}"` });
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
