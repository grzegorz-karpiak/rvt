import { Type, type Static } from "@sinclair/typebox";
import { ProfileNameSchema } from "../core/result/envelope.js";
import { SeveritySchema } from "../core/result/types.js";

/** Built-in rule IDs are `RVT-<AREA>-<NNN>`; the loader checks them against the registry. */
export const RULE_ID_PATTERN = "^RVT-[A-Z]+-[0-9]{3}$";

/** Per-rule overrides; both fields are optional and fall back to the registry defaults. */
export const RuleConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    severity: Type.Optional(SeveritySchema),
  },
  { additionalProperties: false },
);
export type RuleConfig = Static<typeof RuleConfigSchema>;

export const IgnoreConfigSchema = Type.Object(
  {
    /** Paths relative to the project root; the loader rejects entries that escape it. */
    paths: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  },
  { additionalProperties: false },
);
export type IgnoreConfig = Static<typeof IgnoreConfigSchema>;

export const CheckConfigSchema = Type.Object(
  {
    profile: Type.Optional(ProfileNameSchema),
    failOn: Type.Optional(SeveritySchema),
    rules: Type.Optional(
      Type.Record(Type.String({ pattern: RULE_ID_PATTERN }), RuleConfigSchema, {
        additionalProperties: false,
      }),
    ),
  },
  { additionalProperties: false },
);
export type CheckConfig = Static<typeof CheckConfigSchema>;

/** Tool activation: `auto` (default), `required` or `disabled`; booleans are documented aliases. */
export const ToolActivationSchema = Type.Union([
  Type.Literal("auto"),
  Type.Literal("required"),
  Type.Literal("disabled"),
  Type.Boolean(),
]);
export type ToolActivation = Static<typeof ToolActivationSchema>;

/** Knip settings: activation, executable path, profiles that include it and its timeout. */
export const KnipToolConfigSchema = Type.Object(
  {
    enabled: Type.Optional(ToolActivationSchema),
    path: Type.Optional(Type.String({ minLength: 1 })),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
  },
  { additionalProperties: false },
);
export type KnipToolConfig = Static<typeof KnipToolConfigSchema>;

/** Trivy settings: activation, executable path, profiles that include it and its timeout. */
export const TrivyToolConfigSchema = Type.Object(
  {
    enabled: Type.Optional(ToolActivationSchema),
    path: Type.Optional(Type.String({ minLength: 1 })),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
  },
  { additionalProperties: false },
);
export type TrivyToolConfig = Static<typeof TrivyToolConfigSchema>;

/** External tools; the section is additive to v1, so configs without it stay valid. */
export const ToolsConfigSchema = Type.Object(
  { knip: Type.Optional(KnipToolConfigSchema), trivy: Type.Optional(TrivyToolConfigSchema) },
  { additionalProperties: false },
);
export type ToolsConfig = Static<typeof ToolsConfigSchema>;

/** `rvt.config.json` v1. Strict at every level: unknown keys are errors, not guesses. */
export const ConfigFileSchema = Type.Object(
  {
    $schema: Type.Optional(Type.String({ minLength: 1 })),
    version: Type.Literal(1),
    ignore: Type.Optional(IgnoreConfigSchema),
    check: Type.Optional(CheckConfigSchema),
    tools: Type.Optional(ToolsConfigSchema),
  },
  { additionalProperties: false },
);
export type ConfigFile = Static<typeof ConfigFileSchema>;

/**
 * Published JSON Schema for `rvt.config.json`. It is the same TypeBox object the
 * runtime validates against, so the file cannot describe a different contract.
 */
export function configJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "RVT configuration v1",
    description:
      "Project configuration for RVT, read from rvt.config.json. RVT never writes this file.",
    ...ConfigFileSchema,
  };
}

/** Stable serialization (two-space indent, trailing newline) for the committed file. */
export function renderConfigJsonSchema(): string {
  return `${JSON.stringify(configJsonSchema(), null, 2)}\n`;
}
