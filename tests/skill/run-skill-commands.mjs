#!/usr/bin/env node
/**
 * Acceptance runner for the rvt-verify Skill.
 *
 * - Extracts every `rvt ` command from the fenced bash blocks in
 *   skills/rvt-verify/*.md.
 * - Copies the given fixture to a temporary directory and runs each command
 *   there through `node bin/rvt.js` (the CLI must be built first).
 * - Asserts the exit-code set documented for the command, parses JSON output
 *   for `--format json` commands and checks that every relative link in the
 *   Skill files resolves.
 * - Prints the executed command list; exits non-zero on the first mismatch.
 *
 * Usage: node tests/skill/run-skill-commands.mjs <fixture>
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const skillDir = join(repoRoot, "skills", "rvt-verify");
const binPath = join(repoRoot, "bin", "rvt.js");

/**
 * Exit codes the Skill documents for each command. `check` commands may exit
 * 0 or 1 depending on findings and tool availability (a missing tool is a
 * warning under the default `auto` activation), so every command gets a set.
 * A command that is not listed here fails the run: the Skill changed and its
 * documented exit codes must be reviewed.
 */
const EXPECTED_EXIT_CODES = new Map([
  ["rvt check --profile quick --format json", [0, 1]],
  ["rvt rules show RVT-PKG-001", [0]],
  ["rvt check --rule RVT-PKG-001 --format json", [0, 1]],
  ["rvt check --profile ci", [0, 1]],
  ["rvt rules show RVT-PKG-001 --format json", [0]],
  ["rvt check --profile ci --format json", [0, 1]],
  ["rvt tools list", [0]],
  ["rvt stack --format json", [0]],
]);

const failures = [];

function fail(message) {
  failures.push(message);
}

/** Returns the trimmed lines of every fenced bash block in a Markdown file. */
function bashBlockLines(markdown) {
  const lines = [];
  let inBash = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      if (inBash) {
        inBash = false;
      } else {
        inBash = trimmed.slice(3).trim().toLowerCase() === "bash";
      }
      continue;
    }
    if (inBash) lines.push(trimmed);
  }
  return lines;
}

/** Extracts the relative Markdown link targets of a file. */
function relativeLinks(markdown) {
  const targets = [];
  const pattern = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of markdown.matchAll(pattern)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    if (target.startsWith("/")) continue;
    const pathOnly = target.split("#")[0].split("?")[0];
    if (pathOnly) targets.push(pathOnly);
  }
  return targets;
}

/** Splits a command line into argv, honoring simple quotes. */
function tokenize(command) {
  const tokens = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return tokens.map((token) => token.replace(/^["']|["']$/g, ""));
}

function isJsonCommand(command) {
  return /--format(?:\s+|=)json\b/.test(command);
}

function run() {
  const fixtureArg = process.argv[2];
  if (!fixtureArg) {
    console.error("usage: node tests/skill/run-skill-commands.mjs <fixture>");
    process.exit(2);
  }
  const fixturePath = resolve(repoRoot, fixtureArg);
  if (!existsSync(fixturePath)) {
    console.error(`fixture not found: ${fixtureArg}`);
    process.exit(2);
  }
  if (!existsSync(join(repoRoot, "dist", "cli", "main.js"))) {
    console.error("dist/ is missing - run `pnpm build` first");
    process.exit(2);
  }

  const skillFiles = readdirSync(skillDir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => join(skillDir, name));

  // Link check: every relative target referenced by the Skill must exist.
  let linkCount = 0;
  for (const file of skillFiles) {
    const markdown = readFileSync(file, "utf8");
    for (const target of relativeLinks(markdown)) {
      linkCount += 1;
      const resolved = resolve(dirname(file), target);
      if (!existsSync(resolved)) {
        fail(`${file.slice(repoRoot.length + 1)}: broken link ${target}`);
      }
    }
  }

  // Command extraction, de-duplicated in first-seen order.
  const commands = new Map();
  for (const file of skillFiles) {
    for (const line of bashBlockLines(readFileSync(file, "utf8"))) {
      if (!line.startsWith("rvt ")) continue;
      if (!commands.has(line)) commands.set(line, file.slice(repoRoot.length + 1));
    }
  }
  if (commands.size === 0) fail("no `rvt ` commands found in the Skill files");

  const tempRoot = mkdtempSync(join(tmpdir(), "rvt-skill-"));
  const projectDir = join(tempRoot, "project");
  const results = [];
  try {
    cpSync(fixturePath, projectDir, { recursive: true });

    for (const command of commands.keys()) {
      const expected = EXPECTED_EXIT_CODES.get(command);
      if (!expected) {
        fail(`no documented exit codes for: ${command}`);
        results.push({ command, exit: null, expected: null, json: false });
        continue;
      }
      const [executable, ...args] = tokenize(command);
      if (executable !== "rvt") {
        fail(`not an rvt command: ${command}`);
        continue;
      }
      const result = spawnSync(process.execPath, [binPath, ...args], {
        cwd: projectDir,
        encoding: "utf8",
        timeout: 600_000,
      });
      const exit = result.status;
      const wantsJson = isJsonCommand(command);
      results.push({ command, exit, expected, json: wantsJson });

      if (result.error) {
        fail(`${command}: ${result.error.message}`);
        continue;
      }
      if (exit === null || !expected.includes(exit)) {
        fail(
          `${command}: exit ${exit}, expected ${expected.join(" or ")}` +
            (result.stderr ? `\n  stderr: ${result.stderr.trim().split("\n")[0]}` : ""),
        );
        continue;
      }
      if (wantsJson) {
        try {
          const parsed = JSON.parse(result.stdout);
          if (parsed === null || typeof parsed !== "object") {
            fail(`${command}: JSON output is not an object`);
          }
        } catch {
          fail(`${command}: stdout is not valid JSON`);
        }
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  console.log(
    `rvt-verify: ${commands.size} commands from ${skillFiles.length} Skill files, ` +
      `${linkCount} relative links, fixture ${fixtureArg}`,
  );
  console.log("executed commands:");
  for (const { command, exit, expected, json } of results) {
    const codes = expected ? expected.join("|") : "?";
    const jsonNote = json ? ", json ok" : "";
    console.log(`  exit ${exit ?? "?"} (expected ${codes})  ${command}${jsonNote}`);
  }

  if (failures.length > 0) {
    console.error(`rvt-verify: FAILED (${failures.length})`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log("rvt-verify: OK - every command matched its documented exit codes");
}

run();
