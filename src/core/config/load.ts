import { readFile } from "node:fs/promises";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { type ConfigFile, ConfigFileSchema } from "../../schema/config.js";
import { getRule } from "../registry/registry.js";
import type { ConfigSource } from "../result/envelope.js";
import { defaultConfig, type EffectiveConfig, mergeConfig } from "./defaults.js";

/** Name of the project config file at the root. */
export const CONFIG_FILE_NAME = "rvt.config.json";

/** One problem with the config file or its location. */
export interface ConfigIssue {
  /** JSON pointer into the config document; empty when the problem is the file itself. */
  pointer: string;
  message: string;
  hint: string;
}

export interface LoadConfigOptions {
  /** Project root; the default config file is read from here. */
  root: string;
  /** `--config <path>`: an explicit file, resolved against the root. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig?: boolean;
}

export type LoadConfigResult =
  | { ok: true; config: EffectiveConfig; source: ConfigSource; path: string | null }
  | { ok: false; issues: ConfigIssue[] };

/**
 * Reads and strictly validates `rvt.config.json`, or the file named by
 * `--config`, and merges it over the built-in defaults. A missing project file
 * means zero-config operation; every other problem is reported, never guessed
 * around. CLI-flag precedence over these values is resolved by the caller.
 */
export async function loadConfig(options: LoadConfigOptions): Promise<LoadConfigResult> {
  const root = path.resolve(options.root);
  const explicitPath = options.configPath;

  if (options.noConfig === true && explicitPath !== undefined) {
    return fail(
      "",
      "--config and --no-config are mutually exclusive",
      "Keep one of the two flags.",
    );
  }
  if (options.noConfig === true) {
    return defaults();
  }

  const file =
    explicitPath === undefined
      ? path.join(root, CONFIG_FILE_NAME)
      : path.resolve(root, explicitPath);
  const source: ConfigSource = explicitPath === undefined ? "project" : "explicit";

  // Both --config and ignore.paths are confined to the project: a config that
  // points outside it would let a checked-out repository read or trust foreign files.
  if (explicitPath !== undefined && !isInsideRoot(root, file)) {
    return fail(
      "",
      `config path "${explicitPath}" resolves outside the project root`,
      "Pass a path inside the project root.",
    );
  }

  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT" && explicitPath === undefined) {
      return defaults();
    }
    if (errnoCode(error) === "ENOENT") {
      return fail("", "config file not found", "Check the --config path or drop the flag.");
    }
    return fail(
      "",
      `cannot read config: ${errorMessage(error)}`,
      "Check that the file exists and is readable.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail("", `invalid JSON: ${errorMessage(error)}`, "Fix the JSON syntax and run again.");
  }

  const issues = validateConfig(parsed, root);
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return { ok: true, config: mergeConfig(parsed as ConfigFile), source, path: file };
}

/**
 * Validates a parsed config document and returns every issue found. The schema
 * covers shapes and unknown keys; the registry check and the root confinement
 * are semantic rules JSON Schema cannot express.
 */
export function validateConfig(value: unknown, root: string): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const error of Value.Errors(ConfigFileSchema, value)) {
    issues.push({
      pointer: error.path,
      message: error.message,
      hint: "See schema/rvt.config.schema.json for the accepted fields.",
    });
  }
  if (issues.length > 0) {
    return issues;
  }

  const config = value as ConfigFile;

  for (const ruleId of Object.keys(config.check?.rules ?? {})) {
    if (getRule(ruleId) === undefined) {
      issues.push({
        pointer: `/check/rules/${ruleId}`,
        message: "unknown rule id",
        hint: "Run `rvt rules list` to see the known rule ids.",
      });
    }
  }

  (config.ignore?.paths ?? []).forEach((entry, index) => {
    if (escapesRoot(root, entry)) {
      issues.push({
        pointer: `/ignore/paths/${index}`,
        message: `path "${entry}" escapes the project root`,
        hint: 'Use a path relative to the project root without ".." segments.',
      });
    }
  });

  for (const [toolId, tool] of Object.entries(config.tools ?? {})) {
    const toolPath = tool?.path;
    if (toolPath !== undefined && escapesRoot(root, toolPath)) {
      issues.push({
        pointer: `/tools/${toolId}/path`,
        message: `path "${toolPath}" escapes the project root`,
        hint: 'Use a path relative to the project root without ".." segments.',
      });
    }
  }

  const seenIds = new Set<string>();
  (config.customChecks ?? []).forEach((check, index) => {
    if (seenIds.has(check.id)) {
      issues.push({
        pointer: `/customChecks/${index}/id`,
        message: `duplicate custom check id "${check.id}"`,
        hint: "Give every custom check a unique id.",
      });
    }
    seenIds.add(check.id);

    if ((check.command === undefined) === (check.packageScript === undefined)) {
      issues.push({
        pointer: `/customChecks/${index}`,
        message: "a custom check needs exactly one of command and packageScript",
        hint: "Set either command (no shell) or packageScript (runs through the package manager).",
      });
    }

    if (check.cwd !== undefined && escapesRoot(root, check.cwd)) {
      issues.push({
        pointer: `/customChecks/${index}/cwd`,
        message: `path "${check.cwd}" escapes the project root`,
        hint: 'Use a path relative to the project root without ".." segments.',
      });
    }
  });

  const seenToolIds = new Set<string>();
  (config.customTools ?? []).forEach((tool, index) => {
    if (builtinToolIds.has(tool.id)) {
      issues.push({
        pointer: `/customTools/${index}/id`,
        message: `"${tool.id}" is a built-in tool id`,
        hint: "Choose another id; built-in tools are configured under tools.<id>.",
      });
    } else if (seenToolIds.has(tool.id)) {
      issues.push({
        pointer: `/customTools/${index}/id`,
        message: `duplicate custom tool id "${tool.id}"`,
        hint: "Give every custom tool a unique id.",
      });
    }
    seenToolIds.add(tool.id);

    if (tool.cwd !== undefined && escapesRoot(root, tool.cwd)) {
      issues.push({
        pointer: `/customTools/${index}/cwd`,
        message: `path "${tool.cwd}" escapes the project root`,
        hint: 'Use a path relative to the project root without ".." segments.',
      });
    }
  });

  return issues;
}

/** Tool ids owned by the built-in registry; a custom tool may not shadow them. */
const builtinToolIds: ReadonlySet<string> = new Set(["knip", "trivy", "actionlint", "zizmor"]);

/** Renders issues for stderr: one `file#/pointer: message` line plus its hint each. */
export function formatConfigIssues(file: string, issues: readonly ConfigIssue[]): string {
  return issues
    .map(({ pointer, message, hint }) => {
      const location = pointer === "" ? file : `${file}#${pointer}`;
      return `${location}: ${message}\n  hint: ${hint}`;
    })
    .join("\n");
}

function defaults(): LoadConfigResult {
  return { ok: true, config: defaultConfig(), source: "defaults", path: null };
}

function fail(pointer: string, message: string, hint: string): LoadConfigResult {
  return { ok: false, issues: [{ pointer, message, hint }] };
}

/** True when a config path is absolute or resolves outside the root (no symlink resolution). */
function escapesRoot(root: string, entry: string): boolean {
  return path.isAbsolute(entry) || !isInsideRoot(root, path.resolve(root, entry));
}

/** True when `candidate` is the root itself or a path below it (no symlink resolution). */
function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  if (relative === "") {
    return true;
  }
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

function errnoCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error) {
    const code = (error as NodeJS.ErrnoException).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
