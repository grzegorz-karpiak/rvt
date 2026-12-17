import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ColorMode } from "./options.js";

export interface ColorEnvironment {
  /** `process.stdout.isTTY`; false for pipes, files and CI. */
  isTTY?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolves `--color auto|always|never` to a boolean. `auto` colors only an
 * interactive terminal, never a pipe or a file, and respects `NO_COLOR` and
 * `TERM=dumb`. Pure: the caller supplies the TTY flag and environment.
 */
export function resolveColor(mode: ColorMode, environment: ColorEnvironment = {}): boolean {
  if (mode === "always") {
    return true;
  }
  if (mode === "never") {
    return false;
  }
  const { isTTY = false, env = process.env } = environment;
  return isTTY && !env.NO_COLOR && env.TERM !== "dumb";
}

export interface WriteReportOptions {
  /** Target file; when omitted the report goes to stdout. */
  output?: string;
  stdout: { write(chunk: string): unknown };
}

/**
 * Sends the formatted report to stdout, or to `--output` via a temporary file
 * in the same directory plus a rename, so a reader never sees a partial report
 * and a failed write leaves no fragment behind.
 */
export async function writeReport(report: string, options: WriteReportOptions): Promise<void> {
  if (options.output === undefined) {
    options.stdout.write(report);
    return;
  }
  await writeFileAtomically(options.output, report);
}

export async function writeFileAtomically(target: string, content: string): Promise<void> {
  const resolved = path.resolve(target);
  const temporary = path.join(
    path.dirname(resolved),
    `.${path.basename(resolved)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, content, "utf8");
    await rename(temporary, resolved);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
