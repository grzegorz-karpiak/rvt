import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  ConfigFileSchema,
  type ConfigFile,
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
    };
    expect(Value.Check(ConfigFileSchema, config)).toBe(true);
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
    ];

    for (const [name, value] of cases) {
      it(name, () => {
        expect(Value.Check(ConfigFileSchema, value)).toBe(false);
      });
    }
  });
});
