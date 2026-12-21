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

/** actionlint settings: activation, executable path, profiles that include it and its timeout. */
export const ActionlintToolConfigSchema = Type.Object(
  {
    enabled: Type.Optional(ToolActivationSchema),
    path: Type.Optional(Type.String({ minLength: 1 })),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
  },
  { additionalProperties: false },
);
export type ActionlintToolConfig = Static<typeof ActionlintToolConfigSchema>;

/**
 * zizmor settings: the shared tool fields plus `online`. Offline (the default)
 * keeps the run local; online is an explicit opt-in to network access, and the
 * token is only ever inherited from the environment, never configured here.
 */
export const ZizmorToolConfigSchema = Type.Object(
  {
    enabled: Type.Optional(ToolActivationSchema),
    path: Type.Optional(Type.String({ minLength: 1 })),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
    online: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type ZizmorToolConfig = Static<typeof ZizmorToolConfigSchema>;

/** External tools; the section is additive to v1, so configs without it stay valid. */
export const ToolsConfigSchema = Type.Object(
  {
    knip: Type.Optional(KnipToolConfigSchema),
    trivy: Type.Optional(TrivyToolConfigSchema),
    actionlint: Type.Optional(ActionlintToolConfigSchema),
    zizmor: Type.Optional(ZizmorToolConfigSchema),
  },
  { additionalProperties: false },
);
export type ToolsConfig = Static<typeof ToolsConfigSchema>;

/** Custom check ids become `custom:<id>`; lowercase keeps them stable and shell-friendly. */
export const CUSTOM_CHECK_ID_PATTERN = "^[a-z0-9][a-z0-9-]*$";

/** Environment variable names a custom check may forward or set. */
export const ENV_NAME_PATTERN = "^[A-Za-z_][A-Za-z0-9_]*$";

/** How a custom check builds the environment of its child process. */
export const CustomEnvConfigSchema = Type.Object(
  {
    /** `inherit` (default) passes the current environment; `allowlist` passes a minimal set. */
    mode: Type.Optional(Type.Union([Type.Literal("inherit"), Type.Literal("allowlist")])),
    /** Variable names forwarded from the current environment in `allowlist` mode. */
    allow: Type.Optional(
      Type.Array(Type.String({ pattern: ENV_NAME_PATTERN }), { uniqueItems: true }),
    ),
    /** Explicit values merged last; they are never echoed into the report. */
    set: Type.Optional(Type.Record(Type.String({ pattern: ENV_NAME_PATTERN }), Type.String())),
  },
  { additionalProperties: false },
);
export type CustomEnvConfig = Static<typeof CustomEnvConfigSchema>;

export const CustomCommandSchema = Type.Object(
  {
    command: Type.String({ minLength: 1 }),
    args: Type.Optional(Type.Array(Type.String())),
  },
  { additionalProperties: false },
);
export type CustomCommand = Static<typeof CustomCommandSchema>;

/** One user-declared check: a command or a package script with bounded settings. */
export const CustomCheckConfigSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: CUSTOM_CHECK_ID_PATTERN }),
    enabled: Type.Optional(Type.Boolean()),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    /** Exactly one of `command` and `packageScript` is required (checked by the loader). */
    command: Type.Optional(CustomCommandSchema),
    packageScript: Type.Optional(Type.String({ minLength: 1 })),
    /** Working directory relative to the project root; confined to it. */
    cwd: Type.Optional(Type.String({ minLength: 1 })),
    env: Type.Optional(CustomEnvConfigSchema),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
    output: Type.Optional(
      Type.Union([Type.Literal("rvt-json"), Type.Literal("exit-code")]),
    ),
    /** Severity of the generic finding an `exit-code` failure reports. */
    severity: Type.Optional(SeveritySchema),
  },
  { additionalProperties: false },
);
export type CustomCheckConfig = Static<typeof CustomCheckConfigSchema>;

/** Bounded list: a project never needs hundreds of custom checks. */
export const CustomChecksConfigSchema = Type.Array(CustomCheckConfigSchema, { maxItems: 64 });

/** One user-declared external scanner: a command plus how to read its output. */
export const CustomToolConfigSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, pattern: CUSTOM_CHECK_ID_PATTERN }),
    enabled: Type.Optional(Type.Boolean()),
    profiles: Type.Optional(Type.Array(ProfileNameSchema, { minItems: 1, uniqueItems: true })),
    command: CustomCommandSchema,
    /** Working directory relative to the project root; confined to it. */
    cwd: Type.Optional(Type.String({ minLength: 1 })),
    env: Type.Optional(CustomEnvConfigSchema),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 3_600_000 })),
    /** Required: a scanner must declare whether it emits RVT JSON or SARIF 2.1.0. */
    output: Type.Union([Type.Literal("rvt-json"), Type.Literal("sarif")]),
    /** Fallback severity for rvt-json findings that omit one. */
    severity: Type.Optional(SeveritySchema),
  },
  { additionalProperties: false },
);
export type CustomToolConfig = Static<typeof CustomToolConfigSchema>;

/** Bounded list of user-declared scanners. */
export const CustomToolsConfigSchema = Type.Array(CustomToolConfigSchema, { maxItems: 32 });

/** `rvt.config.json` v1. Strict at every level: unknown keys are errors, not guesses. */
export const ConfigFileSchema = Type.Object(
  {
    $schema: Type.Optional(Type.String({ minLength: 1 })),
    version: Type.Literal(1),
    ignore: Type.Optional(IgnoreConfigSchema),
    check: Type.Optional(CheckConfigSchema),
    tools: Type.Optional(ToolsConfigSchema),
    customChecks: Type.Optional(CustomChecksConfigSchema),
    customTools: Type.Optional(CustomToolsConfigSchema),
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
