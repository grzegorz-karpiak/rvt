import { ResultEnvelopeSchema } from "../core/result/envelope.js";

export function resultJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "RVT result envelope v1",
    description:
      "Machine-readable result of an `rvt check` run. Volatile fields: run.startedAt, run.durationMs, run.root and check durationMs.",
    ...ResultEnvelopeSchema,
  };
}

export function renderResultJsonSchema(): string {
  return `${JSON.stringify(resultJsonSchema(), null, 2)}\n`;
}
