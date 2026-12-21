import { describe, expect, it } from "vitest";
import { defaultConfig, mergeConfig } from "../../src/core/config/defaults.js";
import { validateConfig } from "../../src/core/config/load.js";

const ROOT = "/project";

describe("customTools defaults", () => {
  it("is an empty list when nothing is configured", () => {
    expect(defaultConfig().customTools).toEqual([]);
  });

  it("returns a fresh list so callers cannot leak state between loads", () => {
    const first = defaultConfig();
    first.customTools.push({
      id: "scanner",
      checkId: "tool:scanner",
      enabled: true,
      profiles: ["ci"],
      command: { command: "node", args: [] },
      cwd: ".",
      env: { mode: "inherit", allow: [], set: {} },
      timeoutMs: 1_000,
      output: "sarif",
      severity: "high",
    });

    expect(defaultConfig().customTools).toEqual([]);
  });

  it("resolves every default for a minimal tool", () => {
    const merged = mergeConfig({
      version: 1,
      customTools: [{ id: "scanner", command: { command: "node" }, output: "sarif" }],
    });

    expect(merged.customTools).toEqual([
      {
        id: "scanner",
        checkId: "tool:scanner",
        enabled: true,
        profiles: ["ci", "release"],
        command: { command: "node", args: [] },
        cwd: ".",
        env: { mode: "inherit", allow: [], set: {} },
        timeoutMs: 120_000,
        output: "sarif",
        severity: "high",
      },
    ]);
  });

  it("keeps every explicit setting", () => {
    const merged = mergeConfig({
      version: 1,
      customTools: [
        {
          id: "scanner",
          enabled: false,
          profiles: ["release"],
          command: { command: "node", args: ["scanner.mjs"] },
          cwd: "tools",
          env: { mode: "allowlist", allow: ["CI"], set: { RVT_MODE: "x" } },
          timeoutMs: 5_000,
          output: "rvt-json",
          severity: "low",
        },
      ],
    });

    expect(merged.customTools[0]).toMatchObject({
      checkId: "tool:scanner",
      enabled: false,
      profiles: ["release"],
      command: { command: "node", args: ["scanner.mjs"] },
      cwd: "tools",
      env: { mode: "allowlist", allow: ["CI"], set: { RVT_MODE: "x" } },
      timeoutMs: 5_000,
      output: "rvt-json",
      severity: "low",
    });
  });

  it("copies nested values instead of sharing them with the file", () => {
    const file = {
      version: 1 as const,
      customTools: [
        {
          id: "scanner",
          profiles: ["ci" as const],
          command: { command: "node", args: ["scanner.mjs"] },
          output: "sarif" as const,
        },
      ],
    };
    const merged = mergeConfig(file);
    merged.customTools[0]?.profiles.push("release");
    merged.customTools[0]?.command.args.push("--json");

    expect(file.customTools[0]?.profiles).toEqual(["ci"]);
    expect(file.customTools[0]?.command.args).toEqual(["scanner.mjs"]);
  });
});

describe("customTools validation", () => {
  it("accepts a well-formed list", () => {
    expect(
      validateConfig(
        {
          version: 1,
          customTools: [
            { id: "scanner", command: { command: "node" }, output: "sarif" },
            { id: "other", command: { command: "node" }, output: "rvt-json", cwd: "tools" },
          ],
        },
        ROOT,
      ),
    ).toEqual([]);
  });

  it("rejects ids owned by built-in tools", () => {
    for (const id of ["knip", "trivy", "actionlint", "zizmor"]) {
      const issues = validateConfig(
        { version: 1, customTools: [{ id, command: { command: "node" }, output: "sarif" }] },
        ROOT,
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]?.pointer).toBe("/customTools/0/id");
      expect(issues[0]?.message).toContain("built-in");
    }
  });

  it("rejects duplicate ids", () => {
    const issues = validateConfig(
      {
        version: 1,
        customTools: [
          { id: "scanner", command: { command: "a" }, output: "sarif" },
          { id: "scanner", command: { command: "b" }, output: "sarif" },
        ],
      },
      ROOT,
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.pointer).toBe("/customTools/1/id");
    expect(issues[0]?.message).toContain("duplicate");
  });

  it("rejects a cwd that escapes the project root", () => {
    for (const cwd of ["..", "/etc", "tools/../../outside"]) {
      const issues = validateConfig(
        {
          version: 1,
          customTools: [{ id: "scanner", command: { command: "node" }, output: "sarif", cwd }],
        },
        ROOT,
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]?.pointer).toBe("/customTools/0/cwd");
      expect(issues[0]?.message).toContain("escapes the project root");
    }
  });
});
