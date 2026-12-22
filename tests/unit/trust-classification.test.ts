import { describe, expect, it } from "vitest";
import { listAdapters } from "../../src/core/registry/adapters.js";
import { listRules } from "../../src/core/registry/registry.js";
import { CHECK_ORIGINS, runsInSafeMode, trustClassOf } from "../../src/core/registry/trust.js";

describe("trust classification", () => {
  it("classifies every check origin exactly once", () => {
    expect([...CHECK_ORIGINS].sort()).toEqual(["custom-check", "custom-tool", "rule", "tool"]);
    for (const origin of CHECK_ORIGINS) {
      expect(["inspect", "execute"]).toContain(trustClassOf(origin));
    }
  });

  it("classifies every registered adapter: each one spawns its tool", () => {
    const adapters = listAdapters();
    expect(adapters.length).toBeGreaterThan(0);
    for (const adapter of adapters) {
      // An adapter is a process boundary by definition, whatever its tool does.
      expect(trustClassOf("tool")).toBe("execute");
      expect(runsInSafeMode("tool")).toBe(false);
      expect(adapter.checkId).toMatch(/^tool:/);
    }
    const ids = adapters.map((adapter) => adapter.checkId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("classifies every registered rule as inspect-only: rules never execute project code", () => {
    expect(listRules().length).toBeGreaterThan(0);
    expect(trustClassOf("rule")).toBe("inspect");
    expect(runsInSafeMode("rule")).toBe(true);
  });

  it("never runs user-defined checks in safe mode", () => {
    expect(runsInSafeMode("custom-check")).toBe(false);
    expect(runsInSafeMode("custom-tool")).toBe(false);
  });
});
