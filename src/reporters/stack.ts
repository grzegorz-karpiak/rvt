import { createColors } from "picocolors";
import type {
  ApplicationNode,
  FrameworkName,
  PackageManager,
  StackAmbiguity,
  StackEvidence,
  StackModel,
  WorkspaceNode,
} from "../core/stack/model.js";
import { sanitize } from "./terminal.js";

export interface StackTerminalOptions {
  /** Printed in the header so the report matches `rvt --version`. */
  rvtVersion: string;
  /** ANSI colors; the CLI resolves `--color auto|always|never` to this boolean. */
  color?: boolean;
}

const FRAMEWORK_LABELS: Record<FrameworkName, string> = {
  next: "Next.js",
  react: "React",
  nestjs: "NestJS",
  vue: "Vue",
  vite: "Vite",
  fastify: "Fastify",
  express: "Express",
};

const WORKSPACE_KIND_LABELS: Record<WorkspaceNode["kind"], string> = {
  root: "root",
  workspace: "workspace",
  application: "application",
  library: "library",
};

interface StackColors {
  bold(text: string): string;
  dim(text: string): string;
  warning(text: string): string;
}

/**
 * Renders the detected stack as a human summary. Pure: no I/O, no clock, no TTY
 * or env reads; the caller decides where the string goes and whether colors are
 * enabled. The result ends with exactly one newline.
 */
export function renderStackTerminal(stack: StackModel, options: StackTerminalOptions): string {
  const colors = createStackColors(options.color ?? false);
  const sections = [
    colors.bold(`RVT ${sanitize(options.rvtVersion)}  root=${sanitize(stack.root)}`),
    renderPackageManagers(stack.packageManagers, colors),
    renderWorkspaces(stack.workspaces, colors),
    renderApplications(stack.applications, colors),
    renderInfrastructure(stack, colors),
    renderAmbiguity(stack.ambiguity, colors),
  ];
  return `${sections.join("\n\n")}\n`;
}

/**
 * Renders the stack as exactly one pretty-printed JSON document. The bare
 * StackModel is the contract (no result envelope: no checks run) and is
 * validated by StackModelSchema at the boundary.
 */
export function renderStackJson(stack: StackModel): string {
  return `${JSON.stringify(stack, null, 2)}\n`;
}

function renderPackageManagers(managers: readonly PackageManager[], colors: StackColors): string {
  if (managers.length === 0) {
    return "Package managers: none";
  }
  const lines = ["Package managers"];
  for (const manager of managers) {
    const version = manager.version === undefined ? "" : `  ${sanitize(manager.version)}`;
    lines.push(`  ${colors.bold(manager.name)}${version}`);
    lines.push(...renderEvidence(manager.evidence, colors, "    "));
  }
  return lines.join("\n");
}

function renderWorkspaces(workspaces: readonly WorkspaceNode[], colors: StackColors): string {
  if (workspaces.length === 0) {
    return "Workspaces: none";
  }
  const lines = [`Workspaces: ${workspaces.length}`];
  for (const workspace of workspaces) {
    const name = workspace.name === undefined ? "" : `  ${sanitize(workspace.name)}`;
    const manager = workspace.packageManager === undefined ? "" : `  ${workspace.packageManager}`;
    lines.push(
      `  ${sanitize(workspace.id)}${name}  ${colors.dim(WORKSPACE_KIND_LABELS[workspace.kind])}${manager}`,
    );
  }
  return lines.join("\n");
}

function renderApplications(applications: readonly ApplicationNode[], colors: StackColors): string {
  if (applications.length === 0) {
    return "Applications: none";
  }
  const lines = [`Applications: ${applications.length}`];
  for (const application of applications) {
    lines.push(`  ${sanitize(application.id)}  runtime=${application.runtime}`);
    for (const framework of application.frameworks) {
      lines.push(`    ${colors.bold(FRAMEWORK_LABELS[framework.name])}`);
      lines.push(...renderEvidence(framework.evidence, colors, "      "));
    }
  }
  return lines.join("\n");
}

function renderInfrastructure(stack: StackModel, colors: StackColors): string {
  const groups = [
    ["Dockerfiles", stack.infrastructure.dockerfiles],
    ["Compose files", stack.infrastructure.composeFiles],
    ["GitHub workflows", stack.infrastructure.githubWorkflows],
  ] as const;
  const present = groups.filter(([, items]) => items.length > 0);
  if (present.length === 0) {
    return "Infrastructure: none";
  }
  const lines = ["Infrastructure"];
  for (const [label, items] of present) {
    lines.push(`  ${colors.dim(label)}`);
    lines.push(...items.map((item) => `    ${sanitize(item)}`));
  }
  return lines.join("\n");
}

function renderAmbiguity(ambiguities: readonly StackAmbiguity[], colors: StackColors): string {
  if (ambiguities.length === 0) {
    return "Ambiguity: none";
  }
  const lines = [`Ambiguity: ${ambiguities.length}`];
  for (const ambiguity of ambiguities) {
    lines.push(`  ${colors.warning(sanitize(ambiguity.kind))}  ${sanitize(ambiguity.message)}`);
    if (ambiguity.candidates.length > 0) {
      const candidates = ambiguity.candidates.map(sanitize).join(", ");
      lines.push(`    ${colors.dim("candidates:")} ${candidates}`);
    }
  }
  return lines.join("\n");
}

function renderEvidence(
  evidence: readonly StackEvidence[],
  colors: StackColors,
  indent: string,
): string[] {
  return evidence.map((item) => {
    const detail = item.detail === "" ? "" : `  ${sanitize(item.detail)}`;
    return `${indent}${colors.dim(item.kind)}  ${sanitize(item.path)}${detail}`;
  });
}

function createStackColors(enabled: boolean): StackColors {
  const colors = createColors(enabled);
  return {
    bold: colors.bold,
    dim: colors.dim,
    warning: colors.yellow,
  };
}
