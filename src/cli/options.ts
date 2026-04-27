import { type Command, Option } from "commander";

export const FORMATS = ["terminal", "json", "sarif"] as const;
export const COLOR_MODES = ["auto", "always", "never"] as const;

export type OutputFormat = (typeof FORMATS)[number];
export type ColorMode = (typeof COLOR_MODES)[number];

export interface GlobalOptions {
  root: string;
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

/**
 * Registers the stage 1 global options on a command. They are added to the
 * root program and to every subcommand so both `rvt --root x check` and
 * `rvt check --root x` parse, as the CLI spec allows global options before or
 * after the command name.
 */
export function addGlobalOptions(command: Command): Command {
  return command
    .addOption(new Option("-r, --root <dir>", "project root").default(process.cwd()))
    .addOption(choice("-f, --format <fmt>", "output format", FORMATS, "terminal"))
    .addOption(new Option("-o, --output <file>", "write the formatted report to a file"))
    .addOption(choice("--color <mode>", "color mode", COLOR_MODES, "auto"));
}
