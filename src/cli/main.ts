import { createRequire } from "node:module";
import { Command, CommanderError } from "commander";
import { addGlobalOptions } from "./options.js";

const require = createRequire(import.meta.url);
const { version } = require("../../package.json") as { version: string };

/** Exit code for a run that produced no verification result (usage error, unsupported project). */
const EXIT_INCOMPLETE = 2;

function buildProgram(onCheck: () => void): Command {
  const program = new Command()
    .name("rvt")
    .description("Deterministic verification for agent-driven development.")
    .version(version, "-v, --version", "print version and exit")
    .showHelpAfterError("Run 'rvt --help' to see the available commands and options.")
    .exitOverride();

  addGlobalOptions(program);
  addGlobalOptions(
    program.command("check").description("detect the current stack and run selected checks"),
  ).action(onCheck);

  return program;
}

/**
 * Runs the CLI. Returns the process exit code instead of calling
 * `process.exit()` so it stays testable and `bin/rvt.js` owns the exit.
 */
export async function main(argv: string[]): Promise<number> {
  let exitCode = 0;
  const program = buildProgram(() => {
    process.stderr.write("rvt check: not implemented yet\n");
    exitCode = EXIT_INCOMPLETE;
  });

  // `rvt` with no command prints help but is not a success (CLI spec).
  if (argv.length === 0) {
    program.outputHelp();
    return EXIT_INCOMPLETE;
  }

  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) {
      // 0 is help/version (already printed); everything else is a usage error.
      return error.exitCode === 0 ? 0 : EXIT_INCOMPLETE;
    }
    throw error;
  }
  return exitCode;
}
