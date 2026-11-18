import path from "node:path";
import { createColors } from "picocolors";
import { DEFAULT_FAIL_ON, type ResultEnvelope } from "../core/result/envelope.js";
import type {
  CheckExecution,
  CheckStatus,
  Finding,
  FindingLocation,
  OverallStatus,
  Severity,
} from "../core/result/types.js";
import type { FrameworkName, LanguageName, StackModel } from "../core/stack/model.js";

export interface TerminalReportOptions {
  /** ANSI colors; the CLI resolves `--color auto|always|never` to this boolean. */
  color?: boolean;
}

const CHECK_STATUS_ORDER: readonly CheckStatus[] = [
  "passed",
  "failed",
  "skipped",
  "not_applicable",
  "unavailable",
  "error",
];

const CHECK_STATUS_LABELS: Record<CheckStatus, string> = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  not_applicable: "not applicable",
  unavailable: "unavailable",
  error: "error",
};

const CHECK_STATUS_HEADINGS: Record<CheckStatus, string> = {
  passed: "PASSED",
  failed: "FAILED",
  skipped: "SKIPPED",
  not_applicable: "NOT APPLICABLE",
  unavailable: "UNAVAILABLE",
  error: "ERROR",
};

const RESULT_LABELS: Record<OverallStatus, string> = {
  passed: "PASSED",
  passed_with_warnings: "PASSED WITH WARNINGS",
  blocked: "BLOCKED",
  incomplete: "INCOMPLETE",
  error: "ERROR",
};

const SEVERITY_ORDER: readonly Severity[] = ["critical", "high", "medium", "low", "info"];

const LANGUAGE_LABELS: Record<LanguageName, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
};

const FRAMEWORK_LABELS: Record<FrameworkName, string> = {
  next: "Next.js",
  react: "React",
  nestjs: "NestJS",
  vue: "Vue",
  vite: "Vite",
  fastify: "Fastify",
  express: "Express",
};

/** Statuses that must explain why the check did not produce an answer. */
const REASON_STATUSES: ReadonlySet<CheckStatus> = new Set([
  "skipped",
  "not_applicable",
  "unavailable",
  "error",
]);

interface ReportColors {
  severity(severity: Severity, text: string): string;
  status(status: CheckStatus, text: string): string;
  result(status: OverallStatus, text: string): string;
  dim(text: string): string;
  bold(text: string): string;
}

/**
 * Renders the human report. Pure: no I/O, no clock, no TTY or env reads; the
 * caller decides where the string goes and whether colors are enabled.
 */
export function renderTerminal(
  envelope: ResultEnvelope,
  options: TerminalReportOptions = {},
): string {
  const colors = createReportColors(options.color ?? false);
  const sections: string[] = [
    renderHeader(envelope, colors),
    renderCounts(envelope),
    ...envelope.findings.map((finding) => renderFinding(finding, colors)),
  ];

  const reasons = envelope.checks.filter(
    (check) =>
      REASON_STATUSES.has(check.status) && check.reason !== undefined && check.reason.trim() !== "",
  );
  if (reasons.length > 0) {
    sections.push(reasons.map((check) => renderReason(check, colors)).join("\n"));
  }

  sections.push(renderResult(envelope, colors));
  return `${sections.join("\n\n")}\n`;
}

function renderHeader(envelope: ResultEnvelope, colors: ReportColors): string {
  const managers = envelope.stack.packageManagers.map((manager) => manager.name).join(", ");
  const project = sanitize(projectName(envelope.stack));
  const suffix = managers === "" ? "" : ` (${managers})`;
  const failOn = envelope.run.failOn ?? DEFAULT_FAIL_ON;
  const header = `RVT ${sanitize(envelope.rvtVersion)}  profile=${envelope.run.profile}  fail-on=${failOn}  project=${project}${suffix}`;

  return `${colors.bold(header)}\nStack: ${stackSummary(envelope.stack)}`;
}

function projectName(stack: StackModel): string {
  const name = stack.workspaces[0]?.name?.trim();
  if (name !== undefined && name !== "") {
    return name;
  }
  return path.basename(stack.root) || stack.root;
}

function stackSummary(stack: StackModel): string {
  const items: string[] = [];
  for (const language of stack.languages ?? []) {
    items.push(LANGUAGE_LABELS[language.name]);
  }
  for (const application of stack.applications) {
    for (const framework of application.frameworks) {
      const label = FRAMEWORK_LABELS[framework.name];
      if (!items.includes(label)) {
        items.push(label);
      }
    }
  }
  if (stack.workspaces.length > 1) {
    items.push(`${stack.workspaces.length} workspaces`);
  }
  if (stack.infrastructure.dockerfiles.length > 0) {
    items.push("Dockerfile");
  }
  if (stack.infrastructure.composeFiles.length > 0) {
    items.push("Docker Compose");
  }
  if (stack.infrastructure.githubWorkflows.length > 0) {
    items.push("GitHub Actions");
  }
  return items.length > 0 ? items.join(", ") : "unknown";
}

function renderCounts(envelope: ResultEnvelope): string {
  const checks = CHECK_STATUS_ORDER.filter(
    (status) => envelope.summary.checks.byStatus[status] > 0,
  ).map((status) => `${envelope.summary.checks.byStatus[status]} ${CHECK_STATUS_LABELS[status]}`);
  const severities = SEVERITY_ORDER.filter(
    (severity) => envelope.summary.findings.bySeverity[severity] > 0,
  ).map((severity) => `${envelope.summary.findings.bySeverity[severity]} ${severity}`);

  return [
    `Checks: ${checks.length > 0 ? checks.join(", ") : "none"}`,
    `Findings: ${severities.length > 0 ? severities.join(", ") : "none"}`,
  ].join("\n");
}

function renderFinding(finding: Finding, colors: ReportColors): string {
  const severity = colors.severity(finding.severity, finding.severity.toUpperCase());
  const lines = [`${severity}  ${sanitize(finding.ruleId)}  ${sanitize(finding.title)}`];
  const location = finding.location === undefined ? "" : formatLocation(finding.location);
  const message = sanitize(finding.message);
  lines.push(location === "" ? `  ${message}` : `  ${location}  ${message}`);

  if (finding.recommendation !== undefined && finding.recommendation.trim() !== "") {
    lines.push(`  ${colors.dim("→")} ${sanitize(finding.recommendation)}`);
  }
  return lines.join("\n");
}

function formatLocation(location: FindingLocation): string {
  let text = sanitize(location.file);
  if (location.line !== undefined) {
    text += `:${location.line}`;
  }
  if (location.column !== undefined) {
    text += `:${location.column}`;
  }
  return text;
}

function renderReason(check: CheckExecution, colors: ReportColors): string {
  const heading = colors.status(check.status, CHECK_STATUS_HEADINGS[check.status]);
  return `${heading}  ${sanitize(check.checkId)}  ${sanitize(check.reason ?? "")}`;
}

function renderResult(envelope: ResultEnvelope, colors: ReportColors): string {
  const label = colors.result(envelope.run.status, RESULT_LABELS[envelope.run.status]);
  const blocking = envelope.summary.findings.blocking;
  const suffix = blocking > 0 ? ` (${blocking} blocking finding${blocking === 1 ? "" : "s"})` : "";
  return `Result: ${label}${suffix}  exit ${envelope.run.exitCode}`;
}

function createReportColors(enabled: boolean): ReportColors {
  const colors = createColors(enabled);
  return {
    severity(severity, text) {
      if (severity === "critical" || severity === "high") {
        return colors.red(text);
      }
      return severity === "medium" ? colors.yellow(text) : colors.dim(text);
    },
    status(status, text) {
      if (status === "failed" || status === "error") {
        return colors.red(text);
      }
      return status === "skipped" || status === "unavailable"
        ? colors.yellow(text)
        : colors.dim(text);
    },
    result(status, text) {
      if (status === "passed") {
        return colors.green(text);
      }
      return status === "passed_with_warnings" ? colors.yellow(text) : colors.red(text);
    },
    dim: colors.dim,
    bold: colors.bold,
  };
}

/**
 * Removes C0/C1 control characters (except tab and newline) so project data
 * cannot inject terminal escapes into the report.
 */
export function sanitize(text: string): string {
  let result = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    const isControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
    if (!isControl) {
      result += character;
    }
  }
  return result;
}
