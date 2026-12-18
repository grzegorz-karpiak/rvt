import { mapSeverity, normalizeFinding, toolSource } from "../../core/result/normalize.js";
import type { Finding, Severity } from "../../core/result/types.js";
import type { KnipIssue } from "./parse.js";

/** Check id shared by every Knip finding and the eventual check execution. */
export const KNIP_CHECK_ID = "tool:knip";

/** Severity per Knip issue type; an unknown type never guesses upward. */
export const KNIP_SEVERITY: Readonly<Record<string, Severity>> = {
  binaries: "high",
  unlisted: "high",
  unresolved: "high",
  dependencies: "medium",
  devDependencies: "medium",
  files: "medium",
  optionalPeerDependencies: "medium",
  catalog: "low",
  catalogReferences: "low",
  duplicates: "low",
  enumMembers: "low",
  exports: "low",
  namespaceMembers: "low",
  subpaths: "low",
  types: "low",
};

interface IssueMeta {
  category: string;
  title: string;
  recommendation: string;
}

const ISSUE_META: Readonly<Record<string, IssueMeta>> = {
  binaries: {
    category: "unused-binary",
    title: "Unused binary",
    recommendation: "Remove the binary or reference it from the project.",
  },
  catalog: {
    category: "catalog",
    title: "Unused catalog entry",
    recommendation: "Remove the catalog entry or use it.",
  },
  catalogReferences: {
    category: "catalog",
    title: "Unused catalog reference",
    recommendation: "Remove the reference or use the catalog entry.",
  },
  dependencies: {
    category: "unused-dependency",
    title: "Unused dependency",
    recommendation: "Remove the dependency or use it in the project.",
  },
  devDependencies: {
    category: "unused-dependency",
    title: "Unused dev dependency",
    recommendation: "Remove the dependency or use it in the project.",
  },
  duplicates: {
    category: "duplicate-export",
    title: "Duplicate export",
    recommendation: "Export the symbol from one place only.",
  },
  enumMembers: {
    category: "unused-export",
    title: "Unused enum member",
    recommendation: "Remove the member or use it.",
  },
  exports: {
    category: "unused-export",
    title: "Unused export",
    recommendation: "Remove the export or use it.",
  },
  files: {
    category: "unused-file",
    title: "Unused file",
    recommendation: "Remove the file or import it from an entry point.",
  },
  namespaceMembers: {
    category: "unused-export",
    title: "Unused namespace member",
    recommendation: "Remove the member or use it.",
  },
  optionalPeerDependencies: {
    category: "unused-dependency",
    title: "Unused optional peer dependency",
    recommendation: "Remove the dependency or use it in the project.",
  },
  subpaths: {
    category: "unused-export",
    title: "Unused subpath export",
    recommendation: "Remove the subpath export or use it.",
  },
  types: {
    category: "unused-export",
    title: "Unused type export",
    recommendation: "Remove the type export or use it.",
  },
  unlisted: {
    category: "unlisted-dependency",
    title: "Unlisted dependency",
    recommendation: "Declare the package in package.json or remove the import.",
  },
  unresolved: {
    category: "unresolved-import",
    title: "Unresolved import",
    recommendation: "Fix the import path or install the missing module.",
  },
};

const FALLBACK_META: IssueMeta = {
  category: "other",
  title: "Knip issue",
  recommendation: "Review the reported issue.",
};

/**
 * Maps normalized Knip issues to contract-v1 findings. The issue type becomes
 * the native rule id, so nothing Knip reported is lost on the way.
 */
export function mapKnipIssues(issues: readonly KnipIssue[]): Finding[] {
  return issues.map((issue) => findingFor(issue));
}

function findingFor(issue: KnipIssue): Finding {
  const meta = ISSUE_META[issue.issueType] ?? FALLBACK_META;
  return normalizeFinding({
    ruleId: KNIP_CHECK_ID,
    source: toolSource({ id: "knip", nativeRuleId: `knip:${issue.issueType}` }),
    severity: mapSeverity(issue.issueType, KNIP_SEVERITY, "info"),
    category: meta.category,
    title: meta.title,
    message: messageFor(issue),
    location: { file: issue.file, line: issue.line, column: issue.column },
    evidence: {
      issueType: issue.issueType,
      ...(issue.name === undefined ? {} : { name: issue.name }),
      ...(issue.parent === undefined ? {} : { parent: issue.parent }),
    },
    recommendation: meta.recommendation,
  });
}

function messageFor(issue: KnipIssue): string {
  const subject = issue.name === undefined ? "" : ` ${issue.name}`;
  switch (issue.issueType) {
    case "files":
      return `Knip reports ${issue.file} as unused.`;
    case "dependencies":
    case "devDependencies":
    case "optionalPeerDependencies":
      return `Knip reports${subject} as an unused dependency in ${issue.file}.`;
    case "unlisted":
      return `Knip reports${subject} as unlisted: imported in ${issue.file} but missing from package.json.`;
    case "unresolved":
      return `Knip cannot resolve${subject} imported in ${issue.file}.`;
    case "binaries":
      return `Knip reports${subject} as an unused binary in ${issue.file}.`;
    case "exports":
    case "types":
    case "enumMembers":
    case "namespaceMembers":
    case "subpaths":
      return `Knip reports${subject} as an unused export in ${issue.file}.`;
    case "duplicates":
      return `Knip reports${subject} as a duplicate export in ${issue.file}.`;
    default:
      return `Knip reports ${issue.issueType}${subject} in ${issue.file}.`;
  }
}
