import { ci001ScriptRule } from "../../checks/ci/ci-001-script.js";
import { ci002NodeVersionRule } from "../../checks/ci/ci-002-node-version.js";
import { compose003ReferencesRule } from "../../checks/compose/compose-003-references.js";
import { docker001PortRule } from "../../checks/docker/docker-001-port.js";
import { docker002ArtifactRule } from "../../checks/docker/docker-002-artifact.js";
import { docker004HealthcheckRule } from "../../checks/docker/docker-004-healthcheck.js";
import { env001UndocumentedRule } from "../../checks/env/env-001-undocumented.js";
import { env002ComposeEnvRule } from "../../checks/env/env-002-compose-env.js";
import { pkg001ManifestRule } from "../../checks/package/pkg-001-manifest.js";
import { pkg002LockfilesRule } from "../../checks/package/pkg-002-lockfiles.js";
import { pkg003NodeVersionRule } from "../../checks/package/pkg-003-node-version.js";
import { ws001WorkspacesRule } from "../../checks/workspace/ws-001-workspaces.js";
import type { RuleDefinition, RuleDetail, RuleSummary } from "./types.js";

/** Registry order is the report order, then finding id. */
export const BUILTIN_RULES: readonly RuleDefinition[] = [
  pkg001ManifestRule,
  pkg002LockfilesRule,
  pkg003NodeVersionRule,
  ws001WorkspacesRule,
  env001UndocumentedRule,
  env002ComposeEnvRule,
  docker001PortRule,
  docker002ArtifactRule,
  compose003ReferencesRule,
  docker004HealthcheckRule,
  ci001ScriptRule,
  ci002NodeVersionRule,
];

export function listRules(): readonly RuleDefinition[] {
  return BUILTIN_RULES;
}

export function getRule(id: string): RuleDefinition | undefined {
  return BUILTIN_RULES.find((rule) => rule.id === id);
}

function toRuleSummary(rule: RuleDefinition): RuleSummary {
  return {
    id: rule.id,
    title: rule.title,
    category: rule.category,
    defaultSeverity: rule.defaultSeverity,
    applicability: rule.applicability,
    status: rule.status,
    since: rule.since,
    documentationPath: rule.documentationPath,
  };
}

function toRuleDetail(rule: RuleDefinition): RuleDetail {
  return {
    ...toRuleSummary(rule),
    description: rule.description,
    rationale: rule.rationale,
    detection: rule.detection,
    limitations: rule.limitations,
  };
}

/** Every rule as the `rvt rules list` document, in registry order. */
export function listRuleSummaries(): RuleSummary[] {
  return BUILTIN_RULES.map(toRuleSummary);
}

/** One rule as the `rvt rules show` document, or `undefined` for an unknown id. */
export function getRuleDetail(id: string): RuleDetail | undefined {
  const rule = getRule(id);
  return rule === undefined ? undefined : toRuleDetail(rule);
}
