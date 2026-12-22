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
  /** `--fail-on` when passed on the command line; config or default otherwise. */
  failOn?: Severity;
  /** `--profile` when passed on the command line; config or default otherwise. */
  profile?: ProfileName;
  /** Repeatable `--rule` ids, in command-line order. */
  rules: string[];
  /** Repeatable `--ignore` globs, in command-line order. */
  ignore: string[];
  /** `--config <path>`; undefined means the default project file. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
  /** `--no-custom`: skip every custom check. */
  noCustom: boolean;
  /** `--safe-mode`: skip every check that executes project code. */
  safeMode: boolean;
}

export interface StackOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  color: ColorMode;
  /** Repeatable root-relative ignore globs, in command-line order. */
  ignore: string[];
  /** `--config <path>`; undefined means the default project file. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
}

/** `rvt init` only detects the stack and decides whether to write the starter config. */
export interface InitOptions {
  root: string;
  /** `--dry-run`: print the config instead of writing it. */
  dryRun: boolean;
}

/** `rvt sync` refreshes the generated inventory from a fresh detection. */
export interface SyncOptions {
  root: string;
  /** `--dry-run`: print the diff instead of writing `.rvt/stack.json`. */
  dryRun: boolean;
  /** Repeatable root-relative ignore globs, in command-line order. */
  ignore: string[];
  /** `--config <path>`; undefined means the default project file. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
}

/** `rvt tools` reads the config to describe readiness, so it needs root and config flags. */
export interface ToolsOptions {
  root: string;
  format: OutputFormat;
  output?: string;
  color: ColorMode;
  /** `--config <path>`; undefined means the default project file. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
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
 * Commander derives the `config` attribute from `--no-config`, which would
 * overwrite the `--config <path>` value. Keeping the negated flag under its own
 * attribute lets both be observed, so the loader can reject the combination
 * with a proper exit code instead of silently keeping the last one.
 */
class NoConfigOption extends Option {
  override attributeName(): string {
    return "noConfig";
  }
}

/** Same trick for `--no-custom`: keep the negated flag under its own attribute. */
class NoCustomOption extends Option {
  override attributeName(): string {
    return "noCustom";
  }
}

/**
 * Registers `--config <path>` and `--no-config`. Their mutual exclusion is a
 * loader check with a proper exit code, not a parser crash.
 */
export function addConfigOptions(command: Command): Command {
  return command
    .addOption(
      new Option("--config <path>", "explicit config path (default: <root>/rvt.config.json)"),
    )
    .addOption(
      new NoConfigOption("--no-config", "ignore the project config; use documented defaults"),
    );
}

/**
 * Registers the global options on a command. They are added to the root program
 * and to every subcommand so both `rvt --root x check` and `rvt check --root x`
 * parse, as the CLI spec allows global options before or after the command name.
 */
export function addGlobalOptions(command: Command): Command {
  return addIgnoreOption(
    addConfigOptions(addRuleOption(addProfileOption(addFailOnOption(addReportOptions(command))))),
  )
    .addOption(new NoCustomOption("--no-custom", "skip every custom check"))
    .addOption(new Option("--safe-mode", "skip checks that execute project code"));
}

/** Registers what `rvt stack` accepts: the shared report options plus `--ignore` and config. */
export function addStackOptions(command: Command): Command {
  return addIgnoreOption(addConfigOptions(addReportOptions(command)));
}

/** Registers what `rvt init` accepts: where to detect and whether to write. */
export function addInitOptions(command: Command): Command {
  return command
    .addOption(new Option("-r, --root <dir>", "project root").default(process.cwd()))
    .addOption(new Option("--dry-run", "print the config instead of writing it").default(false));
}

/** Registers what `rvt sync` accepts: where to read, what to ignore, whether to write. */
export function addSyncOptions(command: Command): Command {
  return addIgnoreOption(
    addConfigOptions(
      command
        .addOption(new Option("-r, --root <dir>", "project root").default(process.cwd()))
        .addOption(new Option("--dry-run", "print the diff without writing").default(false)),
    ),
  );
}

/** Registers what `rvt tools` accepts: the shared report options plus config. */
export function addToolsOptions(command: Command): Command {
  return addConfigOptions(addReportOptions(command));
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
  const configPath = explicitOption<string>(command, "config");
  const output = resolveOption<string | undefined>(command, "output");
  const failOn = explicitOption<Severity>(command, "failOn");
  const profile = explicitOption<ProfileName>(command, "profile");
  return {
    root: resolveOption<string>(command, "root"),
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
    rules: resolveOption<string[]>(command, "rule"),
    ignore: resolveOption<string[]>(command, "ignore"),
    noConfig: explicitOption<boolean>(command, "noConfig") === false,
    noCustom: explicitOption<boolean>(command, "noCustom") === false,
    safeMode: resolveOption<boolean>(command, "safeMode"),
    ...(configPath === undefined ? {} : { configPath }),
    ...(output === undefined ? {} : { output }),
    ...(failOn === undefined ? {} : { failOn }),
    ...(profile === undefined ? {} : { profile }),
  };
}

/** Reads the effective stack options; repeated `--ignore` values keep their order. */
export function resolveStackOptions(command: Command): StackOptions {
  const configPath = explicitOption<string>(command, "config");
  const output = resolveOption<string | undefined>(command, "output");
  return {
    root: resolveOption<string>(command, "root"),
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
    ignore: resolveOption<string[]>(command, "ignore"),
    noConfig: explicitOption<boolean>(command, "noConfig") === false,
    ...(configPath === undefined ? {} : { configPath }),
    ...(output === undefined ? {} : { output }),
  };
}

/** Reads the effective init options; a root-level `--root` still applies. */
export function resolveInitOptions(command: Command): InitOptions {
  return {
    root: resolveOption<string>(command, "root"),
    dryRun: resolveOption<boolean>(command, "dryRun"),
  };
}

/** Reads the effective sync options; root-level `--root`/`--ignore`/config flags still apply. */
export function resolveSyncOptions(command: Command): SyncOptions {
  const configPath = explicitOption<string>(command, "config");
  return {
    root: resolveOption<string>(command, "root"),
    dryRun: resolveOption<boolean>(command, "dryRun"),
    ignore: resolveOption<string[]>(command, "ignore"),
    noConfig: explicitOption<boolean>(command, "noConfig") === false,
    ...(configPath === undefined ? {} : { configPath }),
  };
}

/** Reads the effective tools options; root-level `--format`/`--color`/config flags still apply. */
export function resolveToolsOptions(command: Command): ToolsOptions {
  const configPath = explicitOption<string>(command, "config");
  const output = resolveOption<string | undefined>(command, "output");
  return {
    root: resolveOption<string>(command, "root"),
    format: resolveOption<OutputFormat>(command, "format"),
    color: resolveOption<ColorMode>(command, "color"),
    noConfig: explicitOption<boolean>(command, "noConfig") === false,
    ...(configPath === undefined ? {} : { configPath }),
    ...(output === undefined ? {} : { output }),
  };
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
  const explicit = explicitOption<T>(command, name);
  return explicit === undefined ? (command.getOptionValue(name) as T) : explicit;
}

/**
 * The value of an option that came from the command line, or undefined when it
 * is only a default. Commander applies defaults at every level, so precedence
 * (CLI > config > default) depends on this check, not on the value itself.
 */
export function explicitOption<T>(command: Command, name: string): T | undefined {
  let current: Command | undefined = command;
  while (current !== undefined) {
    if (current.getOptionValueSource(name) === "cli") {
      return current.getOptionValue(name) as T;
    }
    current = current.parent ?? undefined;
  }
  return undefined;
}
