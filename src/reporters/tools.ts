import { createColors } from "picocolors";
import {
  hasUnreadyRequiredTool,
  type ToolReport,
  type ToolStatus,
} from "../core/registry/tools.js";
import { sanitize } from "./terminal.js";

export interface ToolsTerminalOptions {
  /** Printed in the header so the report matches `rvt --version`. */
  rvtVersion: string;
  /** ANSI colors; the CLI resolves `--color auto|always|never` to this boolean. */
  color?: boolean;
}

interface ToolsColors {
  bold(text: string): string;
  dim(text: string): string;
  warning(text: string): string;
}

/**
 * Renders `rvt tools list` as a human summary. Pure: no I/O, no clock, no TTY
 * or env reads; the caller decides where the string goes. Ends with one newline.
 */
export function renderToolsListTerminal(
  reports: readonly ToolReport[],
  options: ToolsTerminalOptions,
): string {
  return renderToolsTerminal(reports, options, "tools");
}

/** Renders `rvt tools check`: the same blocks plus the readiness verdict. */
export function renderToolsCheckTerminal(
  reports: readonly ToolReport[],
  options: ToolsTerminalOptions,
): string {
  const colors = createToolsColors(options.color ?? false);
  const verdict = hasUnreadyRequiredTool(reports) ? "required tool not ready" : "ok";
  const body = renderToolsTerminal(reports, options, "tools check");
  return `${body}${colors.bold("tools check:")} ${verdict}\n`;
}

/** Exactly one pretty-printed JSON array plus a newline; the bare contract. */
export function renderToolsJson(reports: readonly ToolReport[]): string {
  return `${JSON.stringify(reports, null, 2)}\n`;
}

function renderToolsTerminal(
  reports: readonly ToolReport[],
  options: ToolsTerminalOptions,
  title: string,
): string {
  const colors = createToolsColors(options.color ?? false);
  const header = `RVT ${sanitize(options.rvtVersion)}  ${title} (${reports.length})`;
  const lines = [colors.bold(header)];
  for (const report of reports) {
    lines.push("");
    lines.push(`${colors.bold(sanitize(report.displayName))}  ${sanitize(report.id)}`);
    lines.push(
      `  ${colors.dim("activation")}=${report.activation}  ${colors.dim("status")}=${statusText(report.status, colors)}`,
    );
    if (report.path !== null) {
      lines.push(
        `  ${colors.dim("path")}=${sanitize(report.path)}  ${colors.dim("version")}=${sanitize(report.version ?? "unknown")}`,
      );
    }
    lines.push(
      `  ${colors.dim("supported")}=${sanitize(report.supportedRange)}  ${colors.dim("profiles")}=${report.profiles.join(", ")}`,
    );
    lines.push(`  ${colors.dim("docs")}=${sanitize(report.documentationPath)}`);
    if (report.reason !== undefined) {
      lines.push(`  ${colors.warning("reason:")} ${sanitize(report.reason)}`);
    }
    if (report.hint !== undefined) {
      lines.push(`  ${colors.dim("hint:")} ${sanitize(report.hint)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function statusText(status: ToolStatus, colors: ToolsColors): string {
  return status === "available" ? status : colors.warning(status);
}

function createToolsColors(enabled: boolean): ToolsColors {
  const colors = createColors(enabled);
  return { bold: colors.bold, dim: colors.dim, warning: colors.yellow };
}
