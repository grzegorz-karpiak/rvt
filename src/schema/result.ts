import { ResultEnvelopeSchema } from "../core/result/envelope.js";

/**
 * Published JSON Schema for the result envelope. It is the same TypeBox object
 * the runtime validates against, so the file cannot describe a different contract.
 */
export function resultJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "RVT result envelope v1",
    description:
      "Machine-readable result of an `rvt check` run. Volatile fields: run.startedAt, run.durationMs, run.root and check durationMs.",
    ...ResultEnvelopeSchema,
  };
}

/** Stable serialization (two-space indent, trailing newline) for the committed file. */
export function renderResultJsonSchema(): string {
  return `${JSON.stringify(resultJsonSchema(), null, 2)}\n`;
}
