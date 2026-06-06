import { pkg001ManifestRule } from "../../checks/package/pkg-001-manifest.js";
import type { RuleDefinition } from "./types.js";

/** Registry order is the report order, then finding id. */
export const BUILTIN_RULES: readonly RuleDefinition[] = [pkg001ManifestRule];

export function listRules(): readonly RuleDefinition[] {
  return BUILTIN_RULES;
}

export function getRule(id: string): RuleDefinition | undefined {
  return BUILTIN_RULES.find((rule) => rule.id === id);
}
