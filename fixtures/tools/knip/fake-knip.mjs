#!/usr/bin/env node
// Deterministic Knip stand-in for tests. It never touches the project tree:
// it prints one recorded report and exits like Knip would.
// KNIP_FAKE_MODE: report (default) | empty | malformed | crash
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.env.KNIP_FAKE_MODE ?? "report";

if (mode === "empty") {
  process.stdout.write('{"issues":[],"suppressed":[]}\n');
  process.exit(0);
}

if (mode === "malformed") {
  process.stdout.write('{"issues": [ {"file": "src/a.ts", "exports": [\n');
  process.exit(1);
}

if (mode === "crash") {
  process.stderr.write("knip: configuration could not be loaded\n");
  process.exit(2);
}

process.stdout.write(readFileSync(join(here, "report.json"), "utf8"));
process.exit(1);
