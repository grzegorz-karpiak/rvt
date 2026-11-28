import { type Command, Option } from "commander";
import { DEFAULT_FAIL_ON, PROFILE_NAMES, type ProfileName } from "../core/result/envelope.js";
import { SEVERITY_ORDER, type Severity } from "../core/result/types.js";

export const FORMATS = ["terminal", "json", "sarif"] as const;
export const COLOR_MODES = ["auto", "always", "never"] as const;

export type OutputFormat = (typeof FORMATS)[number];
export type ColorMode = (typeof COLOR_MODES)[number];

export interface GlobalOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  color: ColorMode;
  failOn: Severity;
  profile: ProfileName;
  /** Repeatable `--rule` ids, in command-line order. */
  rules: string[];
}

export interface StackOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  color: ColorMode;
  /** Repeatable root-relative ignore globs, in command-line order. */
  ignore: string[];
}

/** `rvt rules` reads the static registry, so it has no root or check options. */
export interface RulesOptions {
  format: OutputFormat;
  output?: string;
  color: ColorMode;
}

function choice(
  flags: string,
  description: string,
  choices: readonly string[],
  fallback: string,
): Option {
  return new Option(flags, description).choices(choices).default(fallback);
}

/** Registers the options every reporting command shares: where to read, how to print. */
export function addReportOptions(command: Command): Command {
  return command
    .addOption(new Option("-r, --root <dir>", "project root").default(process.cwd()))
    .addOption(choice("-f, --format <fmt>", "output format", FORMATS, "terminal"))
    .addOption(new Option("-o, --output <file>", "write the formatted report to a file"))
    .addOption(choice("--color <mode>", "color mode", COLOR_MODES, "auto"));
}

/** Registers `--fail-on`, which only `rvt check` acts on. */
export function addFailOnOption(command: Command): Command {
  return command.addOption(
    choice(
      "--fail-on <severity>",
      "lowest severity that blocks the run",
      SEVERITY_ORDER,
      DEFAULT_FAIL_ON,
    ),
  );
}

/** Registers `--profile`, which only `rvt check` acts on. */
export function addProfileOption(command: Command): Command {
  return command.addOption(choice("--profile <name>", "check profile", PROFILE_NAMES, "quick"));
}

/** Registers the repeatable `--rule <id>` filter used by `rvt check`. */
export function addRuleOption(command: Command): Command {
  return command.addOption(
    new Option("--rule <id>", "run only the given rule (repeatable)")
      .argParser((value: string, previous: string[]) => [...previous, value])
      .default([]),
  );
}

/** Registers the repeatable `--ignore <glob>` used by stack discovery. */
export function addIgnoreOption(command: Command): Command {
  return command.addOption(
    new Option("--ignore <glob>", "ignore matching root-relative paths (repeatable)")
      .argParser((value: string, previous: string[]) => [...previous, value])
      .default([]),
  );
}

/**
 * Registers the global options on a command. They are added to the root program
 * and to every subcommand so both `rvt --root x check` and `rvt check --root x`
 * parse, as the CLI spec allows global options before or after the command name.
 */
export function addGlobalOptions(command: Command): Command {
  return addRuleOption(addProfileOption(addFailOnOption(addReportOptions(command))));
}

/** Registers what `rvt stack` accepts: the shared report options plus `--ignore`. */
export function addStackOptions(command: Command): Command {
  return addIgnoreOption(addReportOptions(command));
}

/** Registers what `rvt rules` accepts: how to print, not where to read. */
export function addRulesOptions(command: Command): Command {
  return command
    .addOption(choice("-f, --format <fmt>", "output format", FORMATS, "terminal"))
    .addOption(new Option("-o, --output <file>", "write the formatted report to a file"))
    .addOption(choice("--color <mode>", "color mode", COLOR_MODES, "auto"));
}

/**
 * Reads the effective global options for a subcommand. The same options exist
 * on the root program and on the leaf command, and commander's
 * `optsWithGlobals()` lets the root overwrite the leaf - defaults included - so
 * each value is taken from the nearest level where it came from the command
 * line (`source === "cli"`), then from the leaf default.
 */
export function resolveGlobalOptions(command: Command): GlobalOptions {
  const resolved = {
    root: resolveOption<string>(command, "root"),
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
    failOn: resolveOption<Severity>(command, "failOn"),
    profile: resolveOption<ProfileName>(command, "profile"),
    rules: resolveOption<string[]>(command, "rule"),
  };
  const output = resolveOption<string | undefined>(command, "output");
  return output === undefined ? resolved : { ...resolved, output };
}

/** Reads the effective stack options; repeated `--ignore` values keep their order. */
export function resolveStackOptions(command: Command): StackOptions {
  const resolved = {
    root: resolveOption<string>(command, "root"),
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
    ignore: resolveOption<string[]>(command, "ignore"),
  };
  const output = resolveOption<string | undefined>(command, "output");
  return output === undefined ? resolved : { ...resolved, output };
}

/** Reads the effective rules options; root-level `--format`/`--color` still apply. */
export function resolveRulesOptions(command: Command): RulesOptions {
  const resolved = {
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
  };
  const output = resolveOption<string | undefined>(command, "output");
  return output === undefined ? resolved : { ...resolved, output };
}

function resolveOption<T>(command: Command, name: string): T {
  let current: Command | undefined = command;
  while (current !== undefined) {
    if (current.getOptionValueSource(name) === "cli") {
      return current.getOptionValue(name) as T;
    }
    current = current.parent ?? undefined;
  }
  return command.getOptionValue(name) as T;
}
