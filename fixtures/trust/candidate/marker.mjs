#!/usr/bin/env node
// Writes a marker file only when RVT actually executes candidate code. The
// label comes from argv so one script proves both a custom `command` and a
// `packageScript` execution.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const label = process.argv[2] ?? "unknown";
const root = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(root, `marker-${label}.txt`), "executed\n");
