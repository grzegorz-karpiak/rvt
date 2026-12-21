#!/usr/bin/env node
// Deterministic zizmor stand-in for tests. It never touches the project tree:
// it prints recorded JSON and exits like zizmor would.
// ZIZMOR_FAKE_MODE: report (default) | empty | malformed | noinputs | crash | hang
// ZIZMOR_FAKE_REQUIRE_OFFLINE=1 fails unless the adapter passed --offline;
// ZIZMOR_FAKE_REQUIRE_ONLINE=1 fails when it did.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

if (args.includes("--version")) {
  process.stdout.write("zizmor 1.33.1\n");
  process.exit(0);
}

const offline = args.includes("--offline");
if (process.env.ZIZMOR_FAKE_REQUIRE_OFFLINE === "1" && !offline) {
  process.stderr.write("fake zizmor: expected --offline\n");
  process.exit(2);
}
if (process.env.ZIZMOR_FAKE_REQUIRE_ONLINE === "1" && offline) {
  process.stderr.write("fake zizmor: expected online mode without --offline\n");
  process.exit(2);
}

const mode = process.env.ZIZMOR_FAKE_MODE ?? "report";

if (mode === "empty") {
  process.stdout.write("[]\n");
  process.exit(0);
}

if (mode === "malformed") {
  process.stdout.write('[{"ident": "broken\n');
  process.exit(14);
}

if (mode === "noinputs") {
  process.exit(3);
}

if (mode === "crash") {
  process.stderr.write("zizmor: failed to collect inputs: permission denied\n");
  process.exit(2);
}

if (mode === "hang") {
  setTimeout(() => process.exit(0), 10_000);
} else {
  process.stdout.write(readFileSync(join(here, "report.json"), "utf8"));
  process.exit(14);
}
