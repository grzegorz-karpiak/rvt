import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  type ConfigFile,
  ConfigFileSchema,
  renderConfigJsonSchema,
} from "../../src/schema/config.js";

/**
 * The committed schema is a generated artifact: when this test fails on drift,
 * regenerate it with `pnpm vitest run tests/contract/config-schema.test.ts -u`.
 */
const SCHEMA_PATH = "../../schema/rvt.config.schema.json";

describe("config schema v1", () => {
  it("matches the committed JSON Schema", async () => {
    await expect(renderConfigJsonSchema()).toMatchFileSnapshot(SCHEMA_PATH);
  });

  it("accepts a minimal config", () => {
    expect(Value.Check(ConfigFileSchema, { version: 1 })).toBe(true);
  });

  it("accepts a fully populated config", () => {
    const config: ConfigFile = {
      $schema: "./schema/rvt.config.schema.json",
      version: 1,
      ignore: { paths: ["dist", "coverage"] },
      check: {
        profile: "ci",
        failOn: "high",
        rules: {
          "RVT-PKG-001": { enabled: false },
          "RVT-WS-001": { severity: "critical" },
          "RVT-PKG-002": {},
        },
      },
      tools: {
        knip: {
          enabled: "required",
          path: "node_modules/.bin/knip",
          profiles: ["ci", "release"],
          timeoutMs: 600_000,
        },
        trivy: {
          enabled: "auto",
          path: "bin/trivy",
          profiles: ["ci"],
          timeoutMs: 900_000,
        },
      },
    };
    expect(Value.Check(ConfigFileSchema, config)).toBe(true);
  });

  it("accepts boolean tool activation aliases", () => {
    expect(Value.Check(ConfigFileSchema, { version: 1, tools: { knip: { enabled: true } } })).toBe(
      true,
    );
    expect(Value.Check(ConfigFileSchema, { version: 1, tools: { knip: { enabled: false } } })).toBe(
      true,
    );
    expect(Value.Check(ConfigFileSchema, { version: 1, tools: { trivy: { enabled: true } } })).toBe(
      true,
    );
  });

  describe("rejects malformed configs", () => {
    const cases: Array<[string, unknown]> = [
      ["a missing version", { ignore: { paths: ["dist"] } }],
      ["an unsupported version", { version: 2 }],
      ["an unknown top-level key", { version: 1, profiles: {} }],
      ["a non-array ignore.paths", { version: 1, ignore: { paths: "dist" } }],
      ["an empty ignore path", { version: 1, ignore: { paths: [""] } }],
      ["an unknown ignore key", { version: 1, ignore: { files: ["dist"] } }],
      ["an unknown profile", { version: 1, check: { profile: "fast" } }],
      ["an unknown severity", { version: 1, check: { failOn: "blocker" } }],
      ["a non-object rules value", { version: 1, check: { rules: ["RVT-PKG-001"] } }],
      [
        "an unknown key in a rule entry",
        { version: 1, check: { rules: { "RVT-PKG-001": { disabled: true } } } },
      ],
      ["a malformed rule id", { version: 1, check: { rules: { "pkg-001": { enabled: false } } } }],
      [
        "a non-boolean enabled",
        { version: 1, check: { rules: { "RVT-PKG-001": { enabled: "yes" } } } },
      ],
      [
        "an unknown rule severity",
        { version: 1, check: { rules: { "RVT-PKG-001": { severity: "blocker" } } } },
      ],
      ["an unknown tool", { version: 1, tools: { hadolint: {} } }],
      ["an unknown knip key", { version: 1, tools: { knip: { install: true } } }],
      ["an unknown trivy key", { version: 1, tools: { trivy: { scanners: ["vuln"] } } }],
      ["an invalid tool activation", { version: 1, tools: { knip: { enabled: "always" } } }],
      ["a numeric tool activation", { version: 1, tools: { knip: { enabled: 1 } } }],
      ["an empty tool profiles list", { version: 1, tools: { knip: { profiles: [] } } }],
      ["an unknown profile in tools", { version: 1, tools: { knip: { profiles: ["fast"] } } }],
      ["a duplicate profile in tools", { version: 1, tools: { knip: { profiles: ["ci", "ci"] } } }],
      ["a zero tool timeout", { version: 1, tools: { knip: { timeoutMs: 0 } } }],
      ["a tool timeout above the guard", { version: 1, tools: { knip: { timeoutMs: 3_600_001 } } }],
      ["a fractional tool timeout", { version: 1, tools: { knip: { timeoutMs: 1.5 } } }],
      ["an empty tool path", { version: 1, tools: { knip: { path: "" } } }],
    ];

    for (const [name, value] of cases) {
      it(name, () => {
        expect(Value.Check(ConfigFileSchema, value)).toBe(false);
      });
    }
  });
});
