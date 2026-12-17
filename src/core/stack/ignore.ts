/**
 * Ignore policy shared by workspace and infrastructure discovery. Patterns are
 * POSIX, root-relative globs. A pattern without `/` matches a path segment at
 * any depth (gitignore-like); a pattern with `/` is anchored at the root.
 * Ignored directories are pruned before they are entered, never filtered after
 * a full walk.
 */
export const DEFAULT_IGNORED_DIRECTORIES = [
  ".cache",
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "vendor",
] as const;

export class InvalidIgnorePatternError extends Error {
  constructor(pattern: string, reason: string) {
    super(`Invalid --ignore pattern "${pattern}": ${reason}`);
    this.name = "InvalidIgnorePatternError";
  }
}

/** Normalizes one `--ignore` value: POSIX separators, relative, no `..` escape. */
export function normalizeIgnorePattern(pattern: string): string {
  const posix = pattern.trim().replaceAll("\\", "/");
  if (posix === "") {
    throw new InvalidIgnorePatternError(pattern, "the pattern is empty");
  }
  if (posix.startsWith("/") || /^[A-Za-z]:\//.test(posix)) {
    throw new InvalidIgnorePatternError(pattern, "use a path relative to the project root");
  }
  const segments = posix.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) {
    throw new InvalidIgnorePatternError(pattern, "the pattern does not name anything");
  }
  if (segments.includes("..")) {
    throw new InvalidIgnorePatternError(pattern, "the pattern must not escape the project root");
  }
  return segments.join("/");
}

export function normalizeIgnorePatterns(patterns: readonly string[]): string[] {
  return patterns.map(normalizeIgnorePattern);
}

/**
 * Unions ignore patterns from config and the CLI, normalizing each and dropping
 * duplicates while keeping first-seen order.
 */
export function unionIgnorePatterns(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(normalizeIgnorePatterns(lists.flat()))];
}

/** True when the root-relative directory path is pruned by the policy. */
export function isIgnoredDirectory(
  relativePath: string,
  patterns: readonly string[] = [],
): boolean {
  const segments = relativePath.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) {
    return false;
  }
  if (segments.some((segment) => DEFAULT_IGNORED_DIRECTORIES.some((name) => name === segment))) {
    return true;
  }
  return patterns.some((pattern) =>
    pattern.includes("/")
      ? matchesSegments(pattern.split("/"), segments)
      : segments.some((segment) => matchesSegment(pattern, segment)),
  );
}

function matchesSegments(pattern: readonly string[], segments: readonly string[]): boolean {
  return matchFrom(pattern, 0, segments, 0);
}

/** Rooted glob match (`apps/*`, `packages/**`, `*.json`) for discovery tasks. */
export function matchesRootedGlob(pattern: string, relativePath: string): boolean {
  const segments = relativePath.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) {
    return false;
  }
  return matchesSegments(pattern.split("/"), segments);
}

function matchFrom(
  pattern: readonly string[],
  patternIndex: number,
  segments: readonly string[],
  segmentIndex: number,
): boolean {
  if (patternIndex === pattern.length) {
    return segmentIndex === segments.length;
  }
  const token = pattern[patternIndex];
  if (token === "**") {
    for (let next = segmentIndex; next <= segments.length; next += 1) {
      if (matchFrom(pattern, patternIndex + 1, segments, next)) {
        return true;
      }
    }
    return false;
  }
  if (segmentIndex >= segments.length || token === undefined) {
    return false;
  }
  const segment = segments[segmentIndex];
  if (segment === undefined || !matchesSegment(token, segment)) {
    return false;
  }
  return matchFrom(pattern, patternIndex + 1, segments, segmentIndex + 1);
}

/** Matches one glob segment (`*` and `?` only) against one path segment. */
function matchesSegment(pattern: string, segment: string): boolean {
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return pattern === segment;
  }
  let source = "^";
  for (const character of pattern) {
    if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${source}$`).test(segment);
}
