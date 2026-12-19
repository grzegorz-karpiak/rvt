#!/usr/bin/env node
// Deterministic Trivy stand-in for tests. It never touches the project tree and
// never opens a socket: it validates that RVT asked for an offline scan, prints
// one recorded report and exits like Trivy would with `--exit-code 0`.
// TRIVY_FAKE_MODE: report (default) | secret | empty | malformed | crash | db-missing
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.env.TRIVY_FAKE_MODE ?? "report";
const args = process.argv.slice(2);

/** `trivy --version` recorded from Trivy 0.77.0 with a local vulnerability DB. */
const VERSION_OUTPUT = `Version: 0.77.0
Vulnerability DB:
  Version: 2
  UpdatedAt: 2026-12-19 13:11:26.326022121 +0000 UTC
  NextUpdate: 2026-12-20 13:11:26.32602167 +0000 UTC
  DownloadedAt: 2026-12-19 16:57:01.79004633 +0000 UTC
`;

if (args.includes("--version")) {
  // A missing DB exposes no database block, exactly like the real tool.
  process.stdout.write(mode === "db-missing" ? "Version: 0.77.0\n" : VERSION_OUTPUT);
  process.exit(0);
}

// No-network guard: RVT must disable every Trivy feature that could reach the
// network. A regression in the invocation fails here instead of passing quietly.
const flags = [
  ["--scanners", "vuln,secret"],
  ["--format", "json"],
  ["--exit-code", "0"],
];
const switches = [
  "--no-progress",
  "--quiet",
  "--skip-db-update",
  "--skip-check-update",
  "--skip-version-check",
  "--disable-telemetry",
  "--timeout",
];
const missing = [
  ...switches.filter((flag) => !args.includes(flag)),
  ...flags
    .filter(([flag, value]) => args[args.indexOf(flag) + 1] !== value)
    .map(([flag, value]) => `${flag} ${value}`),
];
if (args[0] !== "fs" || args.at(-1) !== "." || missing.length > 0) {
  process.stderr.write(`fake-trivy: unexpected invocation, missing: ${missing.join(", ")}\n`);
  process.exit(3);
}

if (mode === "empty") {
  process.stdout.write('{"SchemaVersion":2,"Trivy":{"Version":"0.77.0"},"Results":[]}\n');
  process.exit(0);
}

if (mode === "malformed") {
  process.stdout.write('{"SchemaVersion": 2, "Results": [ {"Target": "package-lock.json"}\n');
  process.exit(0);
}

if (mode === "crash") {
  process.stderr.write("FATAL DB error: database error: disk I/O failure\n");
  process.exit(1);
}

if (mode === "db-missing") {
  process.stderr.write(readFileSync(join(here, "db-missing.txt"), "utf8"));
  process.exit(1);
}

const reportName = mode === "secret" ? "secret.json" : "vuln.json";
process.stdout.write(readFileSync(join(here, reportName), "utf8"));
process.exit(0);
