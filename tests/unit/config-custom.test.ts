import { describe, expect, it } from "vitest";
import { defaultConfig, mergeConfig } from "../../src/core/config/defaults.js";
import { validateConfig } from "../../src/core/config/load.js";

const ROOT = "/project";

describe("customChecks defaults", () => {
  it("is an empty list when nothing is configured", () => {
    expect(defaultConfig().customChecks).toEqual([]);
  });

  it("returns a fresh list so callers cannot leak state between loads", () => {
    const first = defaultConfig();
    first.customChecks.push({
      id: "lint",
      checkId: "custom:lint",
      enabled: true,
      profiles: ["ci"],
      command: { command: "node", args: [] },
      packageScript: null,
      cwd: ".",
      env: { mode: "inherit", allow: [], set: {} },
      timeoutMs: 1_000,
      output: "exit-code",
      severity: "high",
    });

    expect(defaultConfig().customChecks).toEqual([]);
  });

  it("resolves every default for a minimal command check", () => {
    const merged = mergeConfig({
      version: 1,
      customChecks: [{ id: "lint", command: { command: "node" } }],
    });

    expect(merged.customChecks).toEqual([
      {
        id: "lint",
        checkId: "custom:lint",
        enabled: true,
        profiles: ["ci", "release"],
        command: { command: "node", args: [] },
        packageScript: null,
        cwd: ".",
        env: { mode: "inherit", allow: [], set: {} },
        timeoutMs: 120_000,
        output: "exit-code",
        severity: "high",
      },
    ]);
  });

  it("keeps every explicit setting", () => {
    const merged = mergeConfig({
      version: 1,
      customChecks: [
        {
          id: "migrations",
          enabled: false,
          profiles: ["release"],
          packageScript: "db:check",
          cwd: "packages/db",
          env: { mode: "allowlist", allow: ["NODE_ENV"], set: { CI: "1" } },
          timeoutMs: 5_000,
          output: "rvt-json",
          severity: "low",
        },
      ],
    });

    expect(merged.customChecks[0]).toMatchObject({
      id: "migrations",
      checkId: "custom:migrations",
      enabled: false,
      profiles: ["release"],
      command: null,
      packageScript: "db:check",
      cwd: "packages/db",
      env: { mode: "allowlist", allow: ["NODE_ENV"], set: { CI: "1" } },
      timeoutMs: 5_000,
      output: "rvt-json",
      severity: "low",
    });
  });

  it("copies nested values instead of sharing them with the file", () => {
    const file = {
      version: 1 as const,
      customChecks: [
        {
          id: "lint",
          profiles: ["ci" as const],
          command: { command: "node", args: ["lint.mjs"] },
        },
      ],
    };
    const merged = mergeConfig(file);
    merged.customChecks[0]?.profiles.push("release");
    merged.customChecks[0]?.command?.args.push("--fix");

    expect(file.customChecks[0]?.profiles).toEqual(["ci"]);
    expect(file.customChecks[0]?.command.args).toEqual(["lint.mjs"]);
  });
});

describe("customChecks validation", () => {
  it("accepts a well-formed list", () => {
    expect(
      validateConfig(
        {
          version: 1,
          customChecks: [
            { id: "lint", command: { command: "node", args: ["lint.mjs"] } },
            { id: "db", packageScript: "db:check", cwd: "packages/db" },
          ],
        },
        ROOT,
      ),
    ).toEqual([]);
  });

  it("rejects duplicate ids", () => {
    const issues = validateConfig(
      {
        version: 1,
        customChecks: [
          { id: "lint", command: { command: "a" } },
          { id: "lint", command: { command: "b" } },
        ],
      },
      ROOT,
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.pointer).toBe("/customChecks/1/id");
    expect(issues[0]?.message).toContain("duplicate");
  });

  it("rejects a check with both command and packageScript", () => {
    const issues = validateConfig(
      {
        version: 1,
        customChecks: [{ id: "lint", command: { command: "node" }, packageScript: "lint" }],
      },
      ROOT,
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.pointer).toBe("/customChecks/0");
    expect(issues[0]?.message).toContain("exactly one");
  });

  it("rejects a check with neither command nor packageScript", () => {
    const issues = validateConfig({ version: 1, customChecks: [{ id: "lint" }] }, ROOT);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("exactly one");
  });

  it("rejects a cwd that escapes the project root", () => {
    for (const cwd of ["..", "/etc", "packages/../../outside"]) {
      const issues = validateConfig(
        { version: 1, customChecks: [{ id: "lint", command: { command: "node" }, cwd }] },
        ROOT,
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]?.pointer).toBe("/customChecks/0/cwd");
      expect(issues[0]?.message).toContain("escapes the project root");
    }
  });
});
