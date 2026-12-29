# Environment-contract checks

RVT checks the *names* in a project's environment contract: what the code references, what Compose services expect, and what `.env.example` documents. Values are never part of the contract RVT reads or reports.

## The contract

`.env.example` at the project root is the documented list of variable names. RVT parses it for names only:

- one variable per line, an optional `export ` prefix;
- comments and blank lines are skipped;
- everything after `=` is discarded as soon as the name is read.

Two rules compare that list with the rest of the repository:

| Rule | Compares `.env.example` with | Applies when |
|---|---|---|
| [`RVT-ENV-001`](./rules/RVT-ENV-001.md) | `process.env.NAME`, `process.env["NAME"]`, `import.meta.env.NAME` in JS/TS sources | `.env.example` exists |
| [`RVT-ENV-002`](./rules/RVT-ENV-002.md) | `environment` keys of Docker Compose services | Compose files and `.env.example` exist |

A dynamic access such as `process.env[key]` is a note, not a finding: the name is unknown, and RVT does not guess.

## What RVT never does

- It never opens `.env`, `.env.local` or any other `.env*` file; only the literal `.env.example` is read (asserted by `tests/unit/checks/env-redaction.test.ts`).
- It never copies a value into a finding, evidence, note, terminal line or JSON document. Compose `env_file` entries are reduced to file names and the files are not opened.
- It never validates, interpolates or resolves values.

## Ignore handling

Sources and Compose files come from the same pruned walk as stack detection: the default ignore policy (`node_modules`, `dist`, `.git`, …) always applies, and `ignore.paths` from `rvt.config.json` is unioned with repeatable `--ignore` before the rules run. Ignored directories are never entered.

## Limits

- Only `.env.example` at the project root is consulted; per-workspace example files are not resolved.
- `RVT-ENV-001` recognizes the documented token forms with the TypeScript 7 scanner; computed names stay dynamic notes. It is a token-level scan, not a type checker.
- `RVT-ENV-002` does not read `env_file` contents, does not resolve `${VAR}` interpolation and cannot know variables provided by external orchestration.
- Files above 2 MiB are skipped with a note.

## Statuses and exit codes

- No `.env.example` (or, for `RVT-ENV-002`, no Compose file) → `not_applicable`, which does not change the overall result.
- Findings → `failed`; severity `medium` is below the default `--fail-on high`, so the run is `passed_with_warnings` (exit `0`) unless a stricter threshold is configured.
- A note (dynamic access, invalid YAML, unreadable file) → `unavailable`, also a warning; it is never a silent pass.
