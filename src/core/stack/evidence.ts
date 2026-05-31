import type { StackEvidence } from "./model.js";

/** Repository-relative paths are POSIX on every platform so JSON output is stable. */
export function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

/** Builds one evidence item; `detail` must stay safe text (never file contents or secrets). */
export function createEvidence(
  kind: StackEvidence["kind"],
  evidencePath: string,
  detail: string,
): StackEvidence {
  return { kind, path: toPosixPath(evidencePath), detail };
}

/** Deterministic order independent of filesystem enumeration or locale. */
export function sortEvidence(items: readonly StackEvidence[]): StackEvidence[] {
  return [...items].sort(
    (left, right) =>
      compare(left.path, right.path) ||
      compare(left.kind, right.kind) ||
      compare(left.detail, right.detail),
  );
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
