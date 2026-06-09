import { type CheckExecution, type Finding, severityRank } from "./types.js";

/**
 * Code-unit comparison. `localeCompare` depends on the ICU data shipped with
 * the runtime, so it is not deterministic across platforms.
 */
function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Orders checks by registry order (`order`), then by id, so the report does not
 * depend on scheduling or filesystem order. Unknown ids (custom checks, removed
 * rules) sort after the known ones, alphabetically.
 */
export function sortChecks(
  checks: readonly CheckExecution[],
  order: readonly string[],
): CheckExecution[] {
  const positions = new Map<string, number>();
  for (const [index, checkId] of order.entries()) {
    if (!positions.has(checkId)) {
      positions.set(checkId, index);
    }
  }
  const positionOf = (checkId: string): number => positions.get(checkId) ?? order.length;

  return checks
    .map((check, index) => ({ check, index }))
    .sort((left, right) => {
      const byPosition = positionOf(left.check.checkId) - positionOf(right.check.checkId);
      if (byPosition !== 0) {
        return byPosition;
      }
      const byId = compareText(left.check.checkId, right.check.checkId);
      if (byId !== 0) {
        return byId;
      }
      return left.index - right.index;
    })
    .map(({ check }) => check);
}

/**
 * Stable finding order: severity descending, then location (file, line, column)
 * with unlocated findings last, then rule id. Ties keep their input order.
 */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const compared = compareFindings(left.finding, right.finding);
      return compared !== 0 ? compared : left.index - right.index;
    })
    .map(({ finding }) => finding);
}

function compareFindings(left: Finding, right: Finding): number {
  const bySeverity = severityRank(right.severity) - severityRank(left.severity);
  if (bySeverity !== 0) {
    return bySeverity;
  }

  const leftFile = left.location?.file;
  const rightFile = right.location?.file;
  if (leftFile !== rightFile) {
    if (leftFile === undefined) {
      return 1;
    }
    if (rightFile === undefined) {
      return -1;
    }
    const byFile = compareText(leftFile, rightFile);
    if (byFile !== 0) {
      return byFile;
    }
  }

  const byLine = (left.location?.line ?? 0) - (right.location?.line ?? 0);
  if (byLine !== 0) {
    return byLine;
  }

  const byColumn = (left.location?.column ?? 0) - (right.location?.column ?? 0);
  if (byColumn !== 0) {
    return byColumn;
  }

  return compareText(left.ruleId, right.ruleId);
}
