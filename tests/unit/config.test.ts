import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, mergeConfig } from "../../src/core/config/defaults.js";
import {
  CONFIG_FILE_NAME,
  type ConfigIssue,
  formatConfigIssues,
  type LoadConfigOptions,
  type LoadConfigResult,
  loadConfig,
} from "../../src/core/config/load.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "rvt-config-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(name: string, content: unknown): Promise<string> {
  const file = path.join(root, name);
  const text = typeof content === "string" ? content : JSON.stringify(content, null, 2);
  await writeFile(file, text, "utf8");
  return file;
}

function load(overrides: Omit<Partial<LoadConfigOptions>, "root"> = {}): Promise<LoadConfigResult> {
  return loadConfig({ root, ...overrides });
}

function issues(result: LoadConfigResult): ConfigIssue[] {
  if (result.ok) {
    throw new Error("expected the load to fail");
  }
  return result.issues;
}

describe("defaultConfig", () => {
  it("uses the quick profile, the default fail-on threshold and no entries", () => {
    expect(defaultConfig()).toEqual({
      ignore: { paths: [] },
      check: { profile: "quick", failOn: "high", rules: {} },
      tools: {
        knip: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 300_000 },
        trivy: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 600_000 },
        actionlint: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
        },
        zizmor: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
          online: false,
        },
      },
      customChecks: [],
      customTools: [],
    });
  });

  it("returns fresh objects so callers cannot leak state between loads", () => {
    const first = defaultConfig();
    first.ignore.paths.push("dist");
    first.check.rules["RVT-PKG-001"] = { enabled: false };

    expect(defaultConfig()).toEqual({
      ignore: { paths: [] },
      check: { profile: "quick", failOn: "high", rules: {} },
      tools: {
        knip: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 300_000 },
        trivy: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 600_000 },
        actionlint: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
        },
        zizmor: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
          online: false,
        },
      },
      customChecks: [],
      customTools: [],
    });
  });
});

describe("mergeConfig", () => {
  it("returns the defaults for a minimal file", () => {
    expect(mergeConfig({ version: 1 })).toEqual(defaultConfig());
  });

  it("overlays every file field on the defaults", () => {
    expect(
      mergeConfig({
        version: 1,
        ignore: { paths: ["dist", "coverage"] },
        check: {
          profile: "ci",
          failOn: "critical",
          rules: { "RVT-PKG-001": { enabled: false }, "RVT-WS-001": { severity: "low" } },
        },
        tools: { knip: { enabled: false, timeoutMs: 1_000 } },
      }),
    ).toEqual({
      ignore: { paths: ["dist", "coverage"] },
      check: {
        profile: "ci",
        failOn: "critical",
        rules: { "RVT-PKG-001": { enabled: false }, "RVT-WS-001": { severity: "low" } },
      },
      tools: {
        knip: {
          enabled: "disabled",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 1_000,
        },
        trivy: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 600_000 },
        actionlint: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
        },
        zizmor: {
          enabled: "auto",
          path: null,
          profiles: ["ci", "release"],
          timeoutMs: 300_000,
          online: false,
        },
      },
      customChecks: [],
      customTools: [],
    });
  });

  it("copies ignore.paths instead of sharing the file array", () => {
    const file = { version: 1 as const, ignore: { paths: ["dist"] } };
    const merged = mergeConfig(file);
    merged.ignore.paths.push("coverage");

    expect(file.ignore.paths).toEqual(["dist"]);
  });
});

describe("loadConfig", () => {
  it("returns the defaults when no config file exists", async () => {
    expect(await load()).toEqual({
      ok: true,
      config: defaultConfig(),
      source: "defaults",
      path: null,
    });
  });

  it("reads the project config and merges it over the defaults", async () => {
    const file = await writeConfig(CONFIG_FILE_NAME, { version: 1, check: { profile: "ci" } });

    expect(await load()).toEqual({
      ok: true,
      config: {
        ignore: { paths: [] },
        check: { profile: "ci", failOn: "high", rules: {} },
        tools: {
          knip: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 300_000 },
          trivy: { enabled: "auto", path: null, profiles: ["ci", "release"], timeoutMs: 600_000 },
          actionlint: {
            enabled: "auto",
            path: null,
            profiles: ["ci", "release"],
            timeoutMs: 300_000,
          },
          zizmor: {
            enabled: "auto",
            path: null,
            profiles: ["ci", "release"],
            timeoutMs: 300_000,
            online: false,
          },
        },
        customChecks: [],
        customTools: [],
      },
      source: "project",
      path: file,
    });
  });

  it("lets an explicit --config path win over the project file", async () => {
    await writeConfig(CONFIG_FILE_NAME, { version: 1, check: { profile: "ci" } });
    const explicit = await writeConfig("custom.json", {
      version: 1,
      check: { profile: "release" },
    });

    const result = await load({ configPath: "custom.json" });

    expect(result).toMatchObject({ ok: true, source: "explicit", path: explicit });
    if (!result.ok) {
      throw new Error("unreachable");
    }
    expect(result.config.check.profile).toBe("release");
  });

  it("accepts an absolute --config path inside the root", async () => {
    const file = await writeConfig("custom.json", { version: 1 });

    expect(await load({ configPath: file })).toMatchObject({
      ok: true,
      source: "explicit",
      path: file,
    });
  });

  it("--no-config ignores an existing project config", async () => {
    await writeConfig(CONFIG_FILE_NAME, { version: 1, check: { profile: "ci" } });

    expect(await load({ noConfig: true })).toEqual({
      ok: true,
      config: defaultConfig(),
      source: "defaults",
      path: null,
    });
  });

  it("rejects --config together with --no-config", async () => {
    expect(issues(await load({ configPath: "custom.json", noConfig: true }))).toEqual([
      {
        pointer: "",
        message: "--config and --no-config are mutually exclusive",
        hint: "Keep one of the two flags.",
      },
    ]);
  });

  it("reports a missing explicit config file instead of falling back", async () => {
    expect(issues(await load({ configPath: "missing.json" }))).toEqual([
      {
        pointer: "",
        message: "config file not found",
        hint: "Check the --config path or drop the flag.",
      },
    ]);
  });

  it("rejects an explicit config path outside the root", async () => {
    const [issue] = issues(await load({ configPath: "../outside.json" }));

    expect(issue?.pointer).toBe("");
    expect(issue?.message).toContain("outside the project root");
  });

  it("rejects invalid JSON", async () => {
    await writeConfig(CONFIG_FILE_NAME, "{ nope");

    const [issue] = issues(await load());

    expect(issue?.pointer).toBe("");
    expect(issue?.message).toContain("invalid JSON");
  });

  it("reports a config path that is a directory", async () => {
    await mkdir(path.join(root, "confdir"));

    const [issue] = issues(await load({ configPath: "confdir" }));

    expect(issue?.message).toContain("cannot read config");
  });

  it("reports every schema violation with its JSON pointer", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      version: 1,
      profiles: {},
      check: { profile: "fast", failOn: "blocker" },
    });

    const pointers = issues(await load()).map((issue) => issue.pointer);

    expect(pointers).toEqual(["/profiles", "/check/profile", "/check/failOn"]);
  });

  it("rejects a rule id the registry does not know", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      version: 1,
      check: { rules: { "RVT-XXX-999": { enabled: false } } },
    });

    expect(issues(await load())).toEqual([
      {
        pointer: "/check/rules/RVT-XXX-999",
        message: "unknown rule id",
        hint: "Run `rvt rules list` to see the known rule ids.",
      },
    ]);
  });

  it("accepts rule ids from the registry", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      version: 1,
      check: { rules: { "RVT-PKG-001": { enabled: false } } },
    });

    expect((await load()).ok).toBe(true);
  });

  it("accepts nested relative ignore paths and globs", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      version: 1,
      ignore: { paths: ["dist", "packages/web/coverage", "**/generated"] },
    });

    expect((await load()).ok).toBe(true);
  });

  it("rejects ignore paths that escape the root", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      version: 1,
      ignore: { paths: ["dist", "../secrets", "/etc"] },
    });

    const pointers = issues(await load()).map((issue) => issue.pointer);

    expect(pointers).toEqual(["/ignore/paths/1", "/ignore/paths/2"]);
  });

  it("accepts and ignores $schema", async () => {
    await writeConfig(CONFIG_FILE_NAME, {
      $schema: "./schema/rvt.config.schema.json",
      version: 1,
    });

    expect((await load()).ok).toBe(true);
  });
});

describe("formatConfigIssues", () => {
  it("prefixes each issue with the file and its pointer, then the hint", () => {
    expect(
      formatConfigIssues("rvt.config.json", [
        {
          pointer: "/check/rules/RVT-XXX-999",
          message: "unknown rule id",
          hint: "Run `rvt rules list`.",
        },
        { pointer: "", message: "invalid JSON", hint: "Fix the syntax." },
      ]),
    ).toBe(
      "rvt.config.json#/check/rules/RVT-XXX-999: unknown rule id\n  hint: Run `rvt rules list`.\n" +
        "rvt.config.json: invalid JSON\n  hint: Fix the syntax.",
    );
  });
});
