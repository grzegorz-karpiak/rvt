import type { Finding, Severity } from "../result/types.js";
import type { StackModel } from "../stack/model.js";

/** `RVT-<AREA>-<NNN>`; permanent once released (architecture-plan §2.5). */
export const RULE_ID_PATTERN = /^RVT-[A-Z]+-\d{3}$/;

export interface RuleContext {
  /** Absolute, normalized repository root. */
  root: string;
  stack: StackModel;
  /** Effective root-relative ignore globs (config + CLI union), when available. */
  ignore?: readonly string[];
}

/**
 * A rule reports findings, why it does not apply, or a note. Uncertainty is a
 * note with no finding, never a guessed finding (architecture-plan §2.5).
 */
export interface RuleOutcome {
  findings: Finding[];
  /** Why the rule does not apply here; the check is reported as `not_applicable`. */
  notApplicable?: string;
  note?: string;
}

export interface RuleApplicability {
  frameworks?: string[];
  files?: string[];
  workspaces?: boolean;
}

export interface RuleDefinition {
  id: string;
  title: string;
  category: string;
  defaultSeverity: Severity;
  description: string;
  rationale: string;
  detection: string;
  limitations: string;
  applicability: RuleApplicability;
  documentationPath: string;
  since: string;
  status: "active" | "deprecated";
  run(context: RuleContext): Promise<RuleOutcome>;
}

/**
 * The serializable metadata document of `rvt rules list`. `run` is a function
 * and never part of the document; property order is the JSON contract.
 */
export interface RuleSummary {
  id: string;
  title: string;
  category: string;
  defaultSeverity: Severity;
  applicability: RuleApplicability;
  status: "active" | "deprecated";
  since: string;
  documentationPath: string;
}

/** The `rvt rules show <id>` document: a summary plus the documentation fields. */
export interface RuleDetail extends RuleSummary {
  description: string;
  rationale: string;
  detection: string;
  limitations: string;
}
