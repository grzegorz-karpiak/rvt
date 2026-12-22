/**
 * How a check gets its answer: by reading the project (`inspect`), or by
 * running code that belongs to it (`execute`). `--safe-mode` runs only
 * `inspect` checks, so the classification is the single place that decides
 * what safe mode may start.
 */
export type TrustClass = "inspect" | "execute";

/**
 * The four kinds of check RVT can run. The origin decides the trust class:
 * built-in rules only read files, while tool adapters and user-defined checks
 * spawn processes (the tool binary, a command or a package script).
 */
export type CheckOrigin = "rule" | "tool" | "custom-check" | "custom-tool";

export const CHECK_ORIGINS = [
  "rule",
  "tool",
  "custom-check",
  "custom-tool",
] as const satisfies readonly CheckOrigin[];

const TRUST_BY_ORIGIN: Readonly<Record<CheckOrigin, TrustClass>> = {
  rule: "inspect",
  tool: "execute",
  "custom-check": "execute",
  "custom-tool": "execute",
};

/** The trust class of one check origin; the record makes an unclassified origin a type error. */
export function trustClassOf(origin: CheckOrigin): TrustClass {
  return TRUST_BY_ORIGIN[origin];
}

/** Whether a check of this origin may run under `--safe-mode`. */
export function runsInSafeMode(origin: CheckOrigin): boolean {
  return trustClassOf(origin) === "inspect";
}
