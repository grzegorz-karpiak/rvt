# RVT-ENV-001 — Environment variable used but undocumented

- **Category:** `environment`
- **Default severity:** `medium`
- **Since:** `0.3.0`
- **Applies to:** JS/TS projects with a `.env.example` at the project root.

## What it checks

Non-ignored files with a JS/TS extension (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`) are tokenized and searched for these forms, including optional chaining (`process?.env?.NAME`):

- `process.env.NAME`
- `process.env["NAME"]` and `process.env[`NAME`]`
- `import.meta.env.NAME` and `import.meta.env["NAME"]`

`.env.example` is parsed for names only: one variable per line, an optional `export ` prefix, comments and blank lines skipped. Values are discarded as soon as the name is read. A referenced name that is absent from the example file becomes one finding per name, located at its first reference (file, 1-based line and column).

A dynamic access such as `process.env[key]` or `process.env["PREFIX" + suffix]` is a note, not a finding: RVT cannot know the name, and guessing one would be worse than saying so. A project without `.env.example` is `not_applicable` (reason: `no .env.example at the project root`).

Findings are ordered by name; two runs on the same tree serialize identically.

## Why RVT owns it

The set of environment variables a project needs is spread across source files, deployment files and documentation, and no single tool owns the join. A missing `.env.example` entry breaks a deploy silently; RVT already walks the tree deterministically and can compare the names without ever touching a value.

## Evidence

```json
{
  "name": "API_TOKEN",
  "firstReference": "src/index.ts:3",
  "documented": false
}
```

Evidence is names-only: no value from `.env.example` and no source text is ever copied into it.

## Example

`fixtures/env-undocumented` documents `API_URL` and `PORT` but references `API_TOKEN` and `DATABASE_URL` from `src/index.ts`:

```text
2 findings:
  RVT-ENV-001  API_TOKEN     src/index.ts:3
  RVT-ENV-001  DATABASE_URL  src/index.ts:4
```

`fixtures/env-documented` is the passing control (every referenced name is documented) and `fixtures/env-dynamic` contains only `process.env[key]`, which produces a note instead of a finding.

## Limitations

- Only `.env.example` at the project root is consulted; per-workspace example files are not resolved.
- Only the listed token forms are recognized; computed names stay dynamic notes.
- Values are never read or validated, and `.env` (or any other `.env*` file) is never opened.
- Files above 2 MiB are skipped with a note, and the shared ignore policy (plus `--ignore`/`ignore.paths`) decides which files are scanned.

## Impact on the run

Default severity `medium` is below the default blocking threshold (`failOn: "high"`), so findings are warnings (exit code 0) unless `--fail-on medium` or a stricter policy is used. A note (dynamic access or an unreadable file) makes the check `unavailable`, which is a warning too. A project without `.env.example` is `not_applicable` and does not change the overall result.
