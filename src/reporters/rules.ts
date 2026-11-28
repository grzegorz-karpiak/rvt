import { createColors } from "picocolors";
import type { RuleApplicability, RuleDetail, RuleSummary } from "../core/registry/types.js";
import { sanitize } from "./terminal.js";

export interface RulesTerminalOptions {
  /** Printed in the header so the report matches `rvt --version`. */
  rvtVersion: string;
  /** ANSI colors; the CLI resolves `--color auto|always|never` to this boolean. */
  color?: boolean;
}

interface RulesColors {
  bold(text: string): string;
  dim(text: string): string;
}

/**
 * Renders `rvt rules list` as a human summary. Pure: no I/O, no clock, no TTY
 * or env reads; the caller decides where the string goes and whether colors are
 * enabled. The result ends with exactly one newline.
 */
export function renderRulesListTerminal(
  rules: readonly RuleSummary[],
  options: RulesTerminalOptions,
): string {
  const colors = createRulesColors(options.color ?? false);
  const lines = [colors.bold(`RVT ${sanitize(options.rvtVersion)}  rules (${rules.length})`)];
  for (const rule of rules) {
    lines.push("");
    lines.push(`${colors.bold(sanitize(rule.id))}  ${sanitize(rule.title)}`);
    lines.push(
      `  ${colors.dim("category")}=${sanitize(rule.category)}  ${colors.dim("severity")}=${rule.defaultSeverity}  ${colors.dim("since")}=${sanitize(rule.since)}  ${colors.dim("status")}=${rule.status}`,
    );
    lines.push(`  ${colors.dim("applies to:")} ${describeApplicability(rule.applicability)}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Renders `rvt rules show <id>` as a human summary. Pure, like the list
 * renderer; every registry string is sanitized before it reaches the terminal.
 */
export function renderRuleDetailTerminal(
  detail: RuleDetail,
  options: RulesTerminalOptions,
): string {
  const colors = createRulesColors(options.color ?? false);
  const lines = [
    colors.bold(`RVT ${sanitize(options.rvtVersion)}  rules`),
    "",
    `${colors.bold(sanitize(detail.id))}  ${sanitize(detail.title)}`,
    `  ${colors.dim("category:")} ${sanitize(detail.category)}`,
    `  ${colors.dim("severity:")} ${detail.defaultSeverity}`,
    `  ${colors.dim("since:")} ${sanitize(detail.since)}`,
    `  ${colors.dim("status:")} ${detail.status}`,
    `  ${colors.dim("documentation:")} ${sanitize(detail.documentationPath)}`,
    `  ${colors.dim("applies to:")} ${describeApplicability(detail.applicability)}`,
  ];
  for (const [heading, text] of [
    ["Description", detail.description],
    ["Rationale", detail.rationale],
    ["Detection", detail.detection],
    ["Limitations", detail.limitations],
  ] as const) {
    lines.push("", colors.bold(heading), `  ${sanitize(text)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Exactly one pretty-printed JSON array plus a newline; the bare contract, no envelope. */
export function renderRulesListJson(rules: readonly RuleSummary[]): string {
  return `${JSON.stringify(rules, null, 2)}\n`;
}

/** Exactly one pretty-printed JSON object plus a newline; the bare contract, no envelope. */
export function renderRuleDetailJson(detail: RuleDetail): string {
  return `${JSON.stringify(detail, null, 2)}\n`;
}

/** Deterministic, sanitized applicability text shared by both terminal reports. */
function describeApplicability(applicability: RuleApplicability): string {
  const parts: string[] = [];
  if (applicability.frameworks !== undefined && applicability.frameworks.length > 0) {
    parts.push(`frameworks: ${applicability.frameworks.map(sanitize).join(", ")}`);
  }
  if (applicability.files !== undefined && applicability.files.length > 0) {
    parts.push(`files: ${applicability.files.map(sanitize).join(", ")}`);
  }
  if (applicability.workspaces === true) {
    parts.push("workspaces");
  }
  return parts.length === 0 ? "every project" : parts.join("; ");
}

function createRulesColors(enabled: boolean): RulesColors {
  const colors = createColors(enabled);
  return { bold: colors.bold, dim: colors.dim };
}
