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
        actionlint: {
          enabled: "disabled",
          path: "bin/actionlint",
          profiles: ["release"],
          timeoutMs: 120_000,
        },
        zizmor: {
          enabled: "auto",
          path: "bin/zizmor",
          profiles: ["ci"],
          timeoutMs: 300_000,
          online: true,
        },
      },
      customChecks: [
        {
          id: "lint",
          enabled: true,
          profiles: ["ci", "release"],
          command: { command: "node", args: ["scripts/lint.mjs"] },
          cwd: ".",
          env: { mode: "allowlist", allow: ["NODE_ENV"], set: { CI: "1" } },
          timeoutMs: 120_000,
          output: "rvt-json",
          severity: "high",
        },
        { id: "migrations", packageScript: "db:check", output: "exit-code" },
      ],
      customTools: [
        {
          id: "my-scanner",
          enabled: true,
          profiles: ["ci"],
          command: { command: "node", args: ["scanner.mjs"] },
          cwd: "tools",
          env: { mode: "allowlist", allow: ["CI"] },
          timeoutMs: 60_000,
          output: "sarif",
          severity: "medium",
        },
      ],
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
    expect(
      Value.Check(ConfigFileSchema, { version: 1, tools: { actionlint: { enabled: false } } }),
    ).toBe(true);
    expect(
      Value.Check(ConfigFileSchema, { version: 1, tools: { zizmor: { enabled: true } } }),
    ).toBe(true);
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
      ["an unknown actionlint key", { version: 1, tools: { actionlint: { color: true } } }],
      ["an unknown zizmor key", { version: 1, tools: { zizmor: { persona: "auditor" } } }],
      ["a non-boolean zizmor online", { version: 1, tools: { zizmor: { online: "yes" } } }],
      ["an invalid tool activation", { version: 1, tools: { knip: { enabled: "always" } } }],
      ["a numeric tool activation", { version: 1, tools: { knip: { enabled: 1 } } }],
      ["an empty tool profiles list", { version: 1, tools: { knip: { profiles: [] } } }],
      ["an unknown profile in tools", { version: 1, tools: { knip: { profiles: ["fast"] } } }],
      ["a duplicate profile in tools", { version: 1, tools: { knip: { profiles: ["ci", "ci"] } } }],
      ["a zero tool timeout", { version: 1, tools: { knip: { timeoutMs: 0 } } }],
      ["a tool timeout above the guard", { version: 1, tools: { knip: { timeoutMs: 3_600_001 } } }],
      ["a fractional tool timeout", { version: 1, tools: { knip: { timeoutMs: 1.5 } } }],
      ["an empty tool path", { version: 1, tools: { knip: { path: "" } } }],
      ["a non-array customChecks", { version: 1, customChecks: {} }],
      [
        "a custom check without an id",
        { version: 1, customChecks: [{ command: { command: "x" } }] },
      ],
      [
        "an uppercase custom check id",
        { version: 1, customChecks: [{ id: "Lint", command: { command: "x" } }] },
      ],
      ["an unknown custom check key", { version: 1, customChecks: [{ id: "lint", shell: true }] }],
      [
        "an empty custom command",
        { version: 1, customChecks: [{ id: "lint", command: { command: "" } }] },
      ],
      [
        "non-string custom command args",
        { version: 1, customChecks: [{ id: "lint", command: { command: "x", args: [1] } }] },
      ],
      [
        "an unknown custom env mode",
        { version: 1, customChecks: [{ id: "lint", env: { mode: "clean" } }] },
      ],
      [
        "an invalid env name in allow",
        { version: 1, customChecks: [{ id: "lint", env: { allow: ["BAD-NAME"] } }] },
      ],
      ["an unknown custom output", { version: 1, customChecks: [{ id: "lint", output: "junit" }] }],
      ["a zero custom timeout", { version: 1, customChecks: [{ id: "lint", timeoutMs: 0 }] }],
      [
        "a custom timeout above the guard",
        { version: 1, customChecks: [{ id: "lint", timeoutMs: 3_600_001 }] },
      ],
      [
        "an unknown custom severity",
        { version: 1, customChecks: [{ id: "lint", severity: "blocker" }] },
      ],
      ["a non-array customTools", { version: 1, customTools: {} }],
      [
        "a custom tool without a command",
        { version: 1, customTools: [{ id: "s", output: "sarif" }] },
      ],
      [
        "a custom tool without an output",
        { version: 1, customTools: [{ id: "s", command: { command: "x" } }] },
      ],
      [
        "an unknown custom tool output",
        { version: 1, customTools: [{ id: "s", command: { command: "x" }, output: "junit" }] },
      ],
      [
        "an unknown custom tool key",
        {
          version: 1,
          customTools: [{ id: "s", command: { command: "x" }, output: "sarif", shell: true }],
        },
      ],
      [
        "an uppercase custom tool id",
        {
          version: 1,
          customTools: [{ id: "Scanner", command: { command: "x" }, output: "sarif" }],
        },
      ],
      [
        "a zero custom tool timeout",
        {
          version: 1,
          customTools: [{ id: "s", command: { command: "x" }, output: "sarif", timeoutMs: 0 }],
        },
      ],
    ];

    for (const [name, value] of cases) {
      it(name, () => {
        expect(Value.Check(ConfigFileSchema, value)).toBe(false);
      });
    }
  });
});
