import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  InvalidIgnorePatternError,
  isIgnoredDirectory,
  normalizeIgnorePattern,
} from "../../src/core/stack/ignore.js";
import { walk } from "../../src/core/stack/walk.js";

const tempDirs: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-walk-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ignore policy", () => {
  it("rejects absolute and escaping patterns", () => {
    expect(() => normalizeIgnorePattern("/etc")).toThrow(InvalidIgnorePatternError);
    expect(() => normalizeIgnorePattern("C:\\Windows")).toThrow(InvalidIgnorePatternError);
    expect(() => normalizeIgnorePattern("../outside")).toThrow(InvalidIgnorePatternError);
    expect(() => normalizeIgnorePattern("apps/../../etc")).toThrow(InvalidIgnorePatternError);
    expect(() => normalizeIgnorePattern("   ")).toThrow(InvalidIgnorePatternError);
  });

  it("normalizes separators and redundant segments", () => {
    expect(normalizeIgnorePattern("./apps\\legacy/")).toBe("apps/legacy");
    expect(normalizeIgnorePattern("apps//web")).toBe("apps/web");
  });

  it("matches defaults at any depth and user globs per segment", () => {
    expect(isIgnoredDirectory("apps/web/node_modules")).toBe(true);
    expect(isIgnoredDirectory("dist")).toBe(true);
    expect(isIgnoredDirectory(".git/objects")).toBe(true);
    expect(isIgnoredDirectory("src/app")).toBe(false);

    expect(isIgnoredDirectory("apps/legacy", ["apps/legacy"])).toBe(true);
    expect(isIgnoredDirectory("apps/web", ["apps/*"])).toBe(true);
    expect(isIgnoredDirectory("apps/web/src", ["apps/*"])).toBe(false);
    expect(isIgnoredDirectory("cache/one", ["cache/**"])).toBe(true);
    expect(isIgnoredDirectory("generated.tmp", ["*.tmp"])).toBe(true);
  });
});

describe("walk", () => {
  it("returns sorted POSIX entries and never enters ignored directories", async () => {
    const root = await project({
      "src/app.ts": "",
      "node_modules/pkg/index.js": "",
      "node_modules/pkg/nested/deep.js": "",
      "dist/bundle.js": "",
      ".git/config": "",
      "apps/web/package.json": "{}",
    });

    const visited: string[] = [];
    const entries = await walk(root, { onDirectory: (directory) => visited.push(directory) });

    expect(visited).toEqual([".", "apps", "apps/web", "src"]);
    expect(visited.some((directory) => directory.startsWith("node_modules"))).toBe(false);
    expect(entries.map((entry) => entry.path)).toEqual([
      "apps",
      "apps/web",
      "apps/web/package.json",
      "src",
      "src/app.ts",
    ]);
  });

  it("prunes user patterns before entering the directory", async () => {
    const root = await project({
      "apps/legacy/old.ts": "",
      "apps/web/package.json": "{}",
      "packages/shared/index.ts": "",
    });

    const visited: string[] = [];
    const entries = await walk(root, {
      ignore: ["apps/legacy"],
      onDirectory: (directory) => visited.push(directory),
    });

    expect(visited).toEqual([".", "apps", "apps/web", "packages", "packages/shared"]);
    expect(entries.map((entry) => entry.path)).not.toContain("apps/legacy");
  });

  it("keeps traversal deterministic across runs", async () => {
    const root = await project({ "b/2.ts": "", "a/1.ts": "", "c/3.ts": "" });
    const first = await walk(root);
    const second = await walk(root);
    expect(first).toEqual(second);
  });

  it.skipIf(process.platform === "win32")("does not follow symlinks", async () => {
    const root = await project({ "real/file.ts": "" });
    await symlink(path.join(root, "real"), path.join(root, "linked"), "dir");

    const entries = await walk(root);

    expect(entries.map((entry) => entry.path)).toEqual(["real", "real/file.ts"]);
  });
});
