#!/usr/bin/env node
// Deterministic actionlint stand-in for tests. It never touches the project
// tree: it prints recorded JSONL and exits like actionlint would.
// ACTIONLINT_FAKE_MODE: report (default) | empty | malformed | crash
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

if (args.includes("--version")) {
  process.stdout.write("1.7.7\n");
  process.exit(0);
}

const mode = process.env.ACTIONLINT_FAKE_MODE ?? "report";

if (mode === "empty") {
  process.exit(0);
}

if (mode === "malformed") {
  process.stdout.write('{"message": "broken record\n');
  process.exit(1);
}

if (mode === "crash") {
  process.stderr.write("actionlint: could not read workflow: permission denied\n");
  process.exit(2);
}

process.stdout.write(readFileSync(join(here, "errors.jsonl"), "utf8"));
process.exit(1);
