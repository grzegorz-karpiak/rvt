import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ACTIONLINT_PROFILES,
  DEFAULT_KNIP_PROFILES,
  DEFAULT_TOOL_TIMEOUT_MS,
  DEFAULT_TRIVY_PROFILES,
  DEFAULT_TRIVY_TIMEOUT_MS,
  DEFAULT_ZIZMOR_PROFILES,
  defaultConfig,
  mergeConfig,
} from "../../src/core/config/defaults.js";
import {
  CONFIG_FILE_NAME,
  type ConfigIssue,
  type LoadConfigResult,
  loadConfig,
} from "../../src/core/config/load.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "rvt-config-tools-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(content: unknown): Promise<void> {
  await writeFile(path.join(root, CONFIG_FILE_NAME), JSON.stringify(content, null, 2), "utf8");
}

function load(): Promise<LoadConfigResult> {
  return loadConfig({ root });
}

function issues(result: LoadConfigResult): ConfigIssue[] {
  if (result.ok) {
    throw new Error("expected the load to fail");
  }
  return result.issues;
}

const knipDefaults = {
  enabled: "auto",
  path: null,
  profiles: ["ci", "release"],
  timeoutMs: 300_000,
} as const;

const trivyDefaults = {
  enabled: "auto",
  path: null,
  profiles: ["ci", "release"],
  timeoutMs: 600_000,
} as const;

const actionlintDefaults = {
  enabled: "auto",
  path: null,
  profiles: ["ci", "release"],
  timeoutMs: 300_000,
} as const;

const zizmorDefaults = {
  enabled: "auto",
  path: null,
  profiles: ["ci", "release"],
  timeoutMs: 300_000,
  online: false,
} as const;

const allToolDefaults = {
  knip: knipDefaults,
  trivy: trivyDefaults,
  actionlint: actionlintDefaults,
  zizmor: zizmorDefaults,
} as const;

describe("tools defaults", () => {
  it("defaults Knip to auto, PATH lookup, ci/release and five minutes", () => {
    expect(defaultConfig().tools).toEqual(allToolDefaults);
  });

  it("returns fresh tool objects so callers cannot leak state", () => {
    const first = defaultConfig();
    first.tools.knip.profiles.push("quick");
    first.tools.knip.path = "bin/knip";
    first.tools.trivy.timeoutMs = 1;
    first.tools.actionlint.profiles.push("quick");
    first.tools.zizmor.profiles.push("quick");
    first.tools.zizmor.online = true;

    expect(defaultConfig().tools).toEqual(allToolDefaults);
  });

  it("exposes the shared constants", () => {
    expect(DEFAULT_KNIP_PROFILES).toEqual(["ci", "release"]);
    expect(DEFAULT_TRIVY_PROFILES).toEqual(["ci", "release"]);
    expect(DEFAULT_ACTIONLINT_PROFILES).toEqual(["ci", "release"]);
    expect(DEFAULT_ZIZMOR_PROFILES).toEqual(["ci", "release"]);
    expect(DEFAULT_TOOL_TIMEOUT_MS).toBe(300_000);
    expect(DEFAULT_TRIVY_TIMEOUT_MS).toBe(600_000);
  });
});

describe("mergeConfig tools", () => {
  it("normalizes boolean activation aliases", () => {
    const activation = (enabled: true | false | "disabled") =>
      mergeConfig({ version: 1, tools: { knip: { enabled } } }).tools.knip.enabled;

    expect(activation(true)).toBe("required");
    expect(activation(false)).toBe("disabled");
    expect(activation("disabled")).toBe("disabled");
  });

  it("overlays every knip field", () => {
    expect(
      mergeConfig({
        version: 1,
        tools: {
          knip: {
            enabled: "required",
            path: "node_modules/.bin/knip",
            profiles: ["quick"],
            timeoutMs: 1_000,
          },
        },
      }).tools.knip,
    ).toEqual({
      enabled: "required",
      path: "node_modules/.bin/knip",
      profiles: ["quick"],
      timeoutMs: 1_000,
    });
  });

  it("overlays every trivy field", () => {
    expect(
      mergeConfig({
        version: 1,
        tools: {
          trivy: {
            enabled: "disabled",
            path: "bin/trivy",
            profiles: ["release"],
            timeoutMs: 2_000,
          },
        },
      }).tools.trivy,
    ).toEqual({
      enabled: "disabled",
      path: "bin/trivy",
      profiles: ["release"],
      timeoutMs: 2_000,
    });
  });

  it("overlays every actionlint field", () => {
    expect(
      mergeConfig({
        version: 1,
        tools: {
          actionlint: {
            enabled: "required",
            path: "bin/actionlint",
            profiles: ["quick"],
            timeoutMs: 3_000,
          },
        },
      }).tools.actionlint,
    ).toEqual({
      enabled: "required",
      path: "bin/actionlint",
      profiles: ["quick"],
      timeoutMs: 3_000,
    });
  });

  it("overlays every zizmor field, including the online opt-in", () => {
    expect(
      mergeConfig({
        version: 1,
        tools: {
          zizmor: {
            enabled: "required",
            path: "bin/zizmor",
            profiles: ["quick"],
            timeoutMs: 4_000,
            online: true,
          },
        },
      }).tools.zizmor,
    ).toEqual({
      enabled: "required",
      path: "bin/zizmor",
      profiles: ["quick"],
      timeoutMs: 4_000,
      online: true,
    });
  });

  it("keeps zizmor offline unless the file opts in", () => {
    expect(mergeConfig({ version: 1 }).tools.zizmor.online).toBe(false);
    expect(
      mergeConfig({ version: 1, tools: { zizmor: { enabled: "auto" } } }).tools.zizmor.online,
    ).toBe(false);
  });

  it("copies profiles instead of sharing the file array", () => {
    const file = {
      version: 1 as const,
      tools: {
        knip: { profiles: ["quick" as const] },
        trivy: { profiles: ["release" as const] },
        actionlint: { profiles: ["ci" as const] },
        zizmor: { profiles: ["ci" as const] },
      },
    };
    const merged = mergeConfig(file);
    merged.tools.knip.profiles.push("ci");
    merged.tools.trivy.profiles.push("ci");
    merged.tools.actionlint.profiles.push("release");
    merged.tools.zizmor.profiles.push("release");

    expect(file.tools.knip.profiles).toEqual(["quick"]);
    expect(file.tools.trivy.profiles).toEqual(["release"]);
    expect(file.tools.actionlint.profiles).toEqual(["ci"]);
    expect(file.tools.zizmor.profiles).toEqual(["ci"]);
  });
});

describe("loadConfig tools", () => {
  it("keeps the defaults when the file has no tools section", async () => {
    await writeConfig({ version: 1 });

    const result = await load();

    if (!result.ok) {
      throw new Error("expected the load to succeed");
    }
    expect(result.config.tools.knip).toEqual(knipDefaults);
    expect(result.config.tools.trivy).toEqual(trivyDefaults);
    expect(result.config.tools.actionlint).toEqual(actionlintDefaults);
    expect(result.config.tools.zizmor).toEqual(zizmorDefaults);
  });

  it("accepts a tool path inside the root", async () => {
    await writeConfig({
      version: 1,
      tools: {
        knip: { path: "node_modules/.bin/knip" },
        trivy: { path: "bin/trivy" },
        actionlint: { path: "bin/actionlint" },
        zizmor: { path: "bin/zizmor" },
      },
    });

    const result = await load();

    if (!result.ok) {
      throw new Error("expected the load to succeed");
    }
    expect(result.config.tools.knip.path).toBe("node_modules/.bin/knip");
    expect(result.config.tools.trivy.path).toBe("bin/trivy");
    expect(result.config.tools.actionlint.path).toBe("bin/actionlint");
    expect(result.config.tools.zizmor.path).toBe("bin/zizmor");
  });

  it("rejects a tool path that escapes the root", async () => {
    await writeConfig({ version: 1, tools: { knip: { path: "../knip" } } });

    expect(issues(await load())).toEqual([
      {
        pointer: "/tools/knip/path",
        message: 'path "../knip" escapes the project root',
        hint: 'Use a path relative to the project root without ".." segments.',
      },
    ]);
  });

  it("rejects a trivy path that escapes the root", async () => {
    await writeConfig({ version: 1, tools: { trivy: { path: "../trivy" } } });

    expect(issues(await load()).map((issue) => issue.pointer)).toEqual(["/tools/trivy/path"]);
  });

  it("rejects an actionlint path that escapes the root", async () => {
    await writeConfig({ version: 1, tools: { actionlint: { path: "../actionlint" } } });

    expect(issues(await load()).map((issue) => issue.pointer)).toEqual(["/tools/actionlint/path"]);
  });

  it("rejects a zizmor path that escapes the root", async () => {
    await writeConfig({ version: 1, tools: { zizmor: { path: "../zizmor" } } });

    expect(issues(await load()).map((issue) => issue.pointer)).toEqual(["/tools/zizmor/path"]);
  });

  it("rejects an absolute tool path even inside the root", async () => {
    await writeConfig({ version: 1, tools: { knip: { path: path.join(root, "bin", "knip") } } });

    expect(issues(await load()).map((issue) => issue.pointer)).toEqual(["/tools/knip/path"]);
  });
});
