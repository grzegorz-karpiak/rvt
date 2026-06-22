import type { ResultEnvelope } from "../core/result/envelope.js";

/**
 * Renders the result envelope as exactly one pretty-printed JSON document.
 * Pure: the caller owns stdout, files and exit codes.
 */
export function renderJson(envelope: ResultEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}
