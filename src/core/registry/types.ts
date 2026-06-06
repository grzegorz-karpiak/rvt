import type { Finding, Severity } from "../result/types.js";
import type { StackModel } from "../stack/model.js";

/** `RVT-<AREA>-<NNN>`; permanent once released (architecture-plan §2.5). */
export const RULE_ID_PATTERN = /^RVT-[A-Z]+-\d{3}$/;

export interface RuleContext {
  /** Absolute, normalized repository root. */
  root: string;
  stack: StackModel;
}

/**
 * A rule reports findings or a note. Uncertainty is a note with no finding,
 * never a guessed finding (architecture-plan §2.5).
 */
export interface RuleOutcome {
  findings: Finding[];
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
