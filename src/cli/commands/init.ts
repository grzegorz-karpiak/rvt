import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { CONFIG_FILE_NAME } from "../../core/config/load.js";
import { detectStack } from "../../core/stack/detect.js";
import type { StackModel } from "../../core/stack/model.js";
import { EXIT_INCOMPLETE, EXIT_OK } from "../exit.js";

export interface InitCommandOptions {
  root: string;
  /** `--dry-run`: print the config instead of writing it. */
  dryRun: boolean;
}

export interface InitStreams {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
}

const DEFAULT_STREAMS: InitStreams = { stdout: process.stdout, stderr: process.stderr };

/**
 * The starter config: the schema version is the only required field, so every
 * other value is left to the built-in defaults. Suggestions are printed, never
 * written, because JSON has no comments.
 */
const STARTER_CONFIG = { version: 1 } as const;

/** Shown to the user; `init` never edits `package.json` (OPEN-019). */
const PACKAGE_SCRIPT_SNIPPET = '"scripts": { "rvt:check": "rvt check" }';

/** Stable serialization (two-space indent, trailing newline) for the written file. */
export function renderStarterConfig(): string {
  return `${JSON.stringify(STARTER_CONFIG, null, 2)}\n`;
}

/**
 * Runs `rvt init` and returns its process exit code. It detects the stack,
 * writes a minimal `rvt.config.json` (or only prints it with `--dry-run`) and
 * never overwrites an existing file. Stdout carries only the config preview, so
 * `rvt init --dry-run > rvt.config.json` is safe; every hint goes to stderr.
 */
export async function runInit(
  options: InitCommandOptions,
  streams: InitStreams = DEFAULT_STREAMS,
): Promise<number> {
  const root = path.resolve(options.root);
  const target = path.join(root, CONFIG_FILE_NAME);

  // The file is user-owned: refuse before detecting, and refuse in --dry-run
  // too, so a preview never promises a write the real run would reject.
  if (await pathExists(target)) {
    refuseExisting(target, streams);
    return EXIT_INCOMPLETE;
  }

  const detection = await detectStack(root);
  if (!detection.ok) {
    streams.stderr.write(`rvt init: ${detection.message}\n${detection.hint}\n`);
    return EXIT_INCOMPLETE;
  }
  const { stack } = detection;

  const config = renderStarterConfig();

  if (options.dryRun) {
    streams.stdout.write(config);
    streams.stderr.write(`Dry run: ${CONFIG_FILE_NAME} not written.\n`);
  } else {
    try {
      // "wx" is O_CREAT|O_EXCL: the no-overwrite guarantee comes from the
      // kernel, not from a check-then-write race with another process.
      await writeFile(target, config, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (errnoCode(error) === "EEXIST") {
        refuseExisting(target, streams);
      } else {
        streams.stderr.write(
          `rvt init: cannot write ${CONFIG_FILE_NAME}: ${errorMessage(error)}\n`,
        );
      }
      return EXIT_INCOMPLETE;
    }
    streams.stderr.write(`Created ${CONFIG_FILE_NAME}\n`);
  }

  streams.stderr.write(renderDetectionSummary(stack));
  streams.stderr.write(
    `Suggested package.json script (not written):\n  ${PACKAGE_SCRIPT_SNIPPET}\n`,
  );
  return EXIT_OK;
}

/** Lists at most `SUMMARY_LIMIT` entries per category so a huge monorepo stays readable. */
const SUMMARY_LIMIT = 5;

function renderDetectionSummary(stack: StackModel): string {
  const lines = [
    "Detected stack:",
    `  package managers: ${joinLimited(stack.packageManagers.map((manager) => manager.name))}`,
    `  languages: ${joinLimited((stack.languages ?? []).map((language) => language.name))}`,
    `  workspaces: ${stack.workspaces.length}  applications: ${stack.applications.length}`,
  ];

  if (stack.applications.length > 0) {
    const applications = stack.applications.map((application) =>
      application.frameworks.length === 0
        ? application.id
        : `${application.id} (${application.frameworks.map((framework) => framework.name).join(", ")})`,
    );
    lines.push(`  apps: ${joinLimited(applications)}`);
  }

  const infrastructure = [
    countLabel(stack.infrastructure.dockerfiles.length, "Dockerfile"),
    countLabel(stack.infrastructure.composeFiles.length, "compose file"),
    countLabel(stack.infrastructure.githubWorkflows.length, "GitHub workflow"),
  ].filter((entry): entry is string => entry !== undefined);
  if (infrastructure.length > 0) {
    lines.push(`  infrastructure: ${infrastructure.join(", ")}`);
  }

  if (stack.ambiguity.length > 0) {
    lines.push(`  ambiguity: ${stack.ambiguity.length} (run rvt stack for details)`);
  }

  return `${lines.join("\n")}\n`;
}

function joinLimited(items: readonly string[]): string {
  if (items.length === 0) {
    return "none";
  }
  const shown = items.slice(0, SUMMARY_LIMIT).join(", ");
  return items.length > SUMMARY_LIMIT ? `${shown}, +${items.length - SUMMARY_LIMIT} more` : shown;
}

function countLabel(count: number, noun: string): string | undefined {
  return count === 0 ? undefined : `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function refuseExisting(target: string, streams: InitStreams): void {
  streams.stderr.write(
    `rvt init: ${CONFIG_FILE_NAME} already exists at ${target}\n` +
      "  hint: Edit or delete it, then run rvt init again.\n",
  );
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") {
      return false;
    }
    throw error;
  }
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
