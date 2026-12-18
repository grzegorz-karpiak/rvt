import { createRequire } from "node:module";
import { Command, CommanderError } from "commander";
import { type CheckOptions, runCheck } from "./commands/check.js";
import { type InitCommandOptions, runInit } from "./commands/init.js";
import { type RulesCommandOptions, runRulesList, runRulesShow } from "./commands/rules.js";
import { runStack, type StackCommandOptions } from "./commands/stack.js";
import { runSync, type SyncCommandOptions } from "./commands/sync.js";
import { runToolsCheck, runToolsList, type ToolsCommandOptions } from "./commands/tools.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "./exit.js";
import {
  addGlobalOptions,
  addInitOptions,
  addRulesOptions,
  addStackOptions,
  addSyncOptions,
  addToolsOptions,
  resolveGlobalOptions,
  resolveInitOptions,
  resolveRulesOptions,
  resolveStackOptions,
  resolveSyncOptions,
  resolveToolsOptions,
} from "./options.js";
import { resolveColor } from "./output.js";

const require = createRequire(import.meta.url);
const { version } = require("../../package.json") as { version: string };

interface CommandHandlers {
  onCheck(command: Command): Promise<void>;
  onInit(command: Command): Promise<void>;
  onStack(command: Command): Promise<void>;
  onSync(command: Command): Promise<void>;
  onRulesList(command: Command): Promise<void>;
  onRulesShow(id: string, command: Command): Promise<void>;
  onToolsList(command: Command): Promise<void>;
  onToolsCheck(command: Command): Promise<void>;
}

function buildProgram(handlers: CommandHandlers): Command {
  const program = new Command()
    .name("rvt")
    .description("Deterministic verification for agent-driven development.")
    .version(version, "-v, --version", "print version and exit")
    .showHelpAfterError("Run 'rvt --help' to see the available commands and options.")
    .exitOverride();

  addGlobalOptions(program);
  addGlobalOptions(
    program.command("check").description("detect the current stack and run selected checks"),
  ).action(async (_options: unknown, command: Command) => {
    await handlers.onCheck(command);
  });
  addInitOptions(program.command("init").description("create a starter rvt.config.json")).action(
    async (_options: unknown, command: Command) => {
      await handlers.onInit(command);
    },
  );
  addStackOptions(
    program.command("stack").description("inspect the detected stack with evidence"),
  ).action(async (_options: unknown, command: Command) => {
    await handlers.onStack(command);
  });
  addSyncOptions(
    program.command("sync").description("refresh the generated stack inventory (.rvt/stack.json)"),
  ).action(async (_options: unknown, command: Command) => {
    await handlers.onSync(command);
  });

  const rules = program.command("rules").description("inspect the registered verification rules");
  addRulesOptions(rules.command("list").description("list registered rules")).action(
    async (_options: unknown, command: Command) => {
      await handlers.onRulesList(command);
    },
  );
  addRulesOptions(
    rules.command("show <id>").description("show one rule's metadata and documentation"),
  ).action(async (id: string, _options: unknown, command: Command) => {
    await handlers.onRulesShow(id, command);
  });

  const tools = program.command("tools").description("inspect external tool readiness");
  addToolsOptions(
    tools.command("list").description("list external tools and their readiness"),
  ).action(async (_options: unknown, command: Command) => {
    await handlers.onToolsList(command);
  });
  addToolsOptions(
    tools
      .command("check")
      .description("check external tools; exit 2 when a required tool is not ready"),
  ).action(async (_options: unknown, command: Command) => {
    await handlers.onToolsCheck(command);
  });

  return program;
}

function checkOptions(command: Command): CheckOptions {
  const options = resolveGlobalOptions(command);
  return {
    ...options,
    color: resolveColor(options.color, { isTTY: process.stdout.isTTY, env: process.env }),
    rvtVersion: version,
  };
}

function initOptions(command: Command): InitCommandOptions {
  return resolveInitOptions(command);
}

function stackOptions(command: Command): StackCommandOptions {
  const options = resolveStackOptions(command);
  return {
    ...options,
    color: resolveColor(options.color, { isTTY: process.stdout.isTTY, env: process.env }),
    rvtVersion: version,
  };
}

function syncOptions(command: Command): SyncCommandOptions {
  return resolveSyncOptions(command);
}

function rulesOptions(command: Command): RulesCommandOptions {
  const options = resolveRulesOptions(command);
  return {
    ...options,
    color: resolveColor(options.color, { isTTY: process.stdout.isTTY, env: process.env }),
    rvtVersion: version,
  };
}

function toolsOptions(command: Command): ToolsCommandOptions {
  const options = resolveToolsOptions(command);
  return {
    ...options,
    color: resolveColor(options.color, { isTTY: process.stdout.isTTY, env: process.env }),
    rvtVersion: version,
  };
}

/**
 * Runs the CLI. Returns the process exit code instead of calling
 * `process.exit()` so it stays testable and `bin/rvt.js` owns the exit.
 */
export async function main(argv: string[]): Promise<number> {
  let exitCode = EXIT_OK;
  const program = buildProgram({
    async onCheck(command) {
      exitCode = await runCheck(checkOptions(command));
    },
    async onInit(command) {
      exitCode = await runInit(initOptions(command));
    },
    async onStack(command) {
      exitCode = await runStack(stackOptions(command));
    },
    async onSync(command) {
      exitCode = await runSync(syncOptions(command));
    },
    async onRulesList(command) {
      exitCode = await runRulesList(rulesOptions(command));
    },
    async onRulesShow(id, command) {
      exitCode = await runRulesShow(id, rulesOptions(command));
    },
    async onToolsList(command) {
      exitCode = await runToolsList(toolsOptions(command));
    },
    async onToolsCheck(command) {
      exitCode = await runToolsCheck(toolsOptions(command));
    },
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
      return error.exitCode === 0 ? EXIT_OK : EXIT_INCOMPLETE;
    }
    // An unexpected failure must never masquerade as "blocked" (exit 1).
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`rvt: internal error: ${message}\n`);
    return EXIT_INCOMPLETE;
  }
  return exitCode;
}
