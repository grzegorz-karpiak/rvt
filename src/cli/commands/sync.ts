import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  countInventoryChanges,
  diffInventory,
  INVENTORY_DISPLAY_PATH,
  inventoryPath,
  readInventory,
  renderInventoryDiff,
  serializeInventory,
  summarizeInventoryChanges,
  toInventory,
} from "../../core/config/inventory.js";
import { CONFIG_FILE_NAME, formatConfigIssues, loadConfig } from "../../core/config/load.js";
import { detectStack } from "../../core/stack/detect.js";
import { InvalidIgnorePatternError, unionIgnorePatterns } from "../../core/stack/ignore.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "../exit.js";
import { writeFileAtomically } from "../output.js";

export interface SyncCommandOptions {
  root: string;
  /** `--dry-run`: print the diff without touching the filesystem. */
  dryRun: boolean;
  /** Raw `--ignore` values; validated and unioned with config ignore.paths. */
  ignore: string[];
  /** `--config <path>`; undefined means `<root>/rvt.config.json` when present. */
  configPath?: string;
  /** `--no-config`: ignore the project config entirely. */
  noConfig: boolean;
}

export interface SyncStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: SyncStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * Runs `rvt sync` and returns its process exit code. It re-detects the stack,
 * prints the added/removed/changed diff on stdout and atomically refreshes
 * `.rvt/stack.json`; `--dry-run` stops before any write (not even the `.rvt/`
 * directory is created). A corrupt inventory is a warning, not a failure: the
 * file is generated, so it is regenerated from detection.
 */
export async function runSync(
  options: SyncCommandOptions,
  streams: SyncStreams = DEFAULT_STREAMS,
): Promise<number> {
  const root = path.resolve(options.root);

  const loaded = await loadConfig({
    root,
    ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    ...(options.noConfig ? { noConfig: true } : {}),
  });
  if (!loaded.ok) {
    const file = options.configPath ?? CONFIG_FILE_NAME;
    streams.stderr.write(
      `rvt sync: invalid configuration\n${formatConfigIssues(file, loaded.issues)}\n`,
    );
    return EXIT_INCOMPLETE;
  }

  let ignore: string[];
  try {
    ignore = unionIgnorePatterns(loaded.config.ignore.paths, options.ignore);
  } catch (error) {
    if (error instanceof InvalidIgnorePatternError) {
      streams.stderr.write(`rvt sync: ${error.message}\n`);
      return EXIT_INCOMPLETE;
    }
    throw error;
  }

  const detection = await detectStack(root, { ignore });
  if (!detection.ok) {
    streams.stderr.write(`rvt sync: ${detection.message}\n${detection.hint}\n`);
    return EXIT_INCOMPLETE;
  }

  const target = inventoryPath(root);
  const previous = await readInventory(target);
  if (previous.status === "error") {
    streams.stderr.write(`rvt sync: cannot read ${INVENTORY_DISPLAY_PATH}: ${previous.message}\n`);
    return EXIT_INCOMPLETE;
  }
  if (previous.status === "corrupt") {
    streams.stderr.write(
      `rvt sync: warning: ${INVENTORY_DISPLAY_PATH} is not a valid inventory (${previous.reason}); regenerating from detection\n`,
    );
  }

  const next = toInventory(detection.stack);
  const diff = diffInventory(previous.status === "ok" ? previous.inventory : null, next);
  streams.stdout.write(renderInventoryDiff(diff));

  if (options.dryRun) {
    streams.stderr.write(`Dry run: ${INVENTORY_DISPLAY_PATH} not written.\n`);
    return EXIT_OK;
  }

  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFileAtomically(target, serializeInventory(next));
  } catch (error) {
    streams.stderr.write(
      `rvt sync: cannot write ${INVENTORY_DISPLAY_PATH}: ${errorMessage(error)}\n`,
    );
    return EXIT_INCOMPLETE;
  }

  streams.stderr.write(
    `Wrote ${INVENTORY_DISPLAY_PATH} (${summarizeInventoryChanges(countInventoryChanges(diff))}).\n`,
  );
  return EXIT_OK;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
