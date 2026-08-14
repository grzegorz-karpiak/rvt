import { readdir } from "node:fs/promises";
import path from "node:path";
import { isIgnoredDirectory } from "./ignore.js";

export interface WalkEntry {
  /** Root-relative POSIX path; never contains ignored segments. */
  path: string;
  kind: "file" | "directory";
}

export interface WalkOptions {
  /** Extra root-relative ignore globs; the defaults always apply. */
  ignore?: readonly string[];
  /** Test hook: called once per directory actually entered, never for pruned ones. */
  onDirectory?: (relativePath: string) => void;
}

/**
 * Walks `root` deterministically: sorted entries, POSIX relative paths,
 * ignored directories pruned before they are entered, symlinks never
 * followed. Returns every non-ignored file and directory except the root.
 */
export async function walk(root: string, options: WalkOptions = {}): Promise<WalkEntry[]> {
  const ignore = options.ignore ?? [];
  const entries: WalkEntry[] = [];
  const stack: Array<{ absolute: string; relative: string }> = [{ absolute: root, relative: "" }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      break;
    }
    options.onDirectory?.(current.relative === "" ? "." : current.relative);

    const dirents = await readdir(current.absolute, { withFileTypes: true });
    dirents.sort((left, right) => compare(left.name, right.name));

    const directories: Array<{ absolute: string; relative: string }> = [];
    for (const dirent of dirents) {
      const relative =
        current.relative === "" ? dirent.name : `${current.relative}/${dirent.name}`;
      if (dirent.isSymbolicLink()) {
        // Never follow links: they can point outside the root.
        continue;
      }
      if (dirent.isDirectory()) {
        if (isIgnoredDirectory(relative, ignore)) {
          continue;
        }
        directories.push({ absolute: path.join(current.absolute, dirent.name), relative });
        entries.push({ path: relative, kind: "directory" });
      } else if (dirent.isFile()) {
        entries.push({ path: relative, kind: "file" });
      }
    }

    // Push in reverse so the stack visits directories in sorted order.
    for (let index = directories.length - 1; index >= 0; index -= 1) {
      const directory = directories[index];
      if (directory !== undefined) {
        stack.push(directory);
      }
    }
  }

  entries.sort((left, right) => compare(left.path, right.path) || compare(left.kind, right.kind));
  return entries;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
