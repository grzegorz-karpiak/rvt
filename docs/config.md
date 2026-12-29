# Configuration

RVT runs with zero configuration. A project can add an `rvt.config.json` file at its
root to narrow what runs and how results are interpreted. The file is optional and
strictly validated; missing sections fall back to built-in defaults.

## File ownership

| Path                | Written by             | Committed |
| ------------------- | ---------------------- | --------- |
| `rvt.config.json`   | You                    | Yes       |
| `.rvt/stack.json`   | `rvt sync`             | Yes       |
| `.rvt/cache/`       | RVT                    | No        |
| `.rvt/reports/`     | RVT                    | No        |

RVT never edits `rvt.config.json`. The generated inventory `.rvt/stack.json` is a
review artifact, refreshed deliberately with `rvt sync`.

## Commands

### `rvt init`

Creates a minimal `rvt.config.json` (`{ "version": 1 }`) after detecting the stack.

```bash
rvt init
rvt init --root fixtures/monorepo-pnpm --dry-run
rvt init --dry-run > rvt.config.json
```

`init` never overwrites an existing config: it exits `2` and leaves the file
untouched. It never edits `package.json`; it only prints a suggested script
snippet on stderr. With `--dry-run` the config preview goes to stdout and nothing
is written, so the redirect above is safe as long as `rvt.config.json` does not
exist yet.

### `rvt sync`

Writes the detected stack to `.rvt/stack.json`, the committed review artifact.

```bash
rvt sync
rvt sync --dry-run
```

It prints the added, removed and changed entries (`+`, `-`, `~`) and writes the
inventory atomically (temporary file plus rename in `.rvt/`). `--dry-run` prints
the same diff without touching the filesystem, not even creating `.rvt/`. A
corrupt inventory is a warning, not an error: it is regenerated from detection.
`sync` never edits `rvt.config.json`.

## Schema v1

The machine-readable schema ships as [`schema/rvt.config.schema.json`](../schema/rvt.config.schema.json).

| Field                    | Type                                              | Required | Meaning |
| ------------------------ | ------------------------------------------------- | -------- | ------- |
| `$schema`                | `string`                                          | No       | Editor hint pointing at the schema file. |
| `version`                | `1`                                               | Yes      | Schema version; the only accepted value is `1`. |
| `ignore.paths`           | `string[]`                                        | No       | Paths, relative to the project root, excluded from inspection. |
| `check.profile`          | `"quick" \| "ci" \| "release"`                     | No       | Profile that selects which checks may run. |
| `check.failOn`           | `"info" \| "low" \| "medium" \| "high" \| "critical"` | No    | Lowest severity that blocks the run. |
| `check.rules`            | `{ [ruleId]: { enabled?, severity? } }`           | No       | Per-rule overrides; keys match `RVT-<AREA>-<NNN>`. |
| `tools.knip.enabled`     | `"auto" \| "required" \| "disabled" \| boolean`    | No       | Knip activation; `true`/`false` alias `required`/`disabled`; default `auto`. |
| `tools.knip.path`        | `string`                                          | No       | Knip executable, relative to the project root and confined to it; default: resolve through `PATH`. |
| `tools.knip.profiles`    | `("quick" \| "ci" \| "release")[]`                 | No       | Profiles that include Knip; default `["ci", "release"]`. |
| `tools.knip.timeoutMs`   | `integer` (`1`–`3600000`)                          | No       | Timeout of one Knip run in milliseconds; default `300000` (5 minutes). |
| `tools.trivy.enabled`    | `"auto" \| "required" \| "disabled" \| boolean`    | No       | Trivy activation; `true`/`false` alias `required`/`disabled`; default `auto`. |
| `tools.trivy.path`       | `string`                                          | No       | Trivy executable, relative to the project root and confined to it; default: resolve through `PATH`. |
| `tools.trivy.profiles`   | `("quick" \| "ci" \| "release")[]`                 | No       | Profiles that include Trivy; default `["ci", "release"]`. |
| `tools.trivy.timeoutMs`  | `integer` (`1`–`3600000`)                          | No       | Timeout of one Trivy run in milliseconds; default `600000` (10 minutes). |
| `tools.actionlint.enabled` | `"auto" \| "required" \| "disabled" \| boolean`  | No       | actionlint activation; `true`/`false` alias `required`/`disabled`; default `auto`. |
| `tools.actionlint.path`  | `string`                                          | No       | actionlint executable, relative to the project root and confined to it; default: resolve through `PATH`. |
| `tools.actionlint.profiles` | `("quick" \| "ci" \| "release")[]`              | No       | Profiles that include actionlint; default `["ci", "release"]`. |
| `tools.actionlint.timeoutMs` | `integer` (`1`–`3600000`)                      | No       | Timeout of one actionlint run in milliseconds; default `300000` (5 minutes). |
| `tools.zizmor.enabled`   | `"auto" \| "required" \| "disabled" \| boolean`    | No       | zizmor activation; `true`/`false` alias `required`/`disabled`; default `auto`. |
| `tools.zizmor.path`      | `string`                                          | No       | zizmor executable, relative to the project root and confined to it; default: resolve through `PATH`. |
| `tools.zizmor.profiles`  | `("quick" \| "ci" \| "release")[]`                 | No       | Profiles that include zizmor; default `["ci", "release"]`. |
| `tools.zizmor.timeoutMs` | `integer` (`1`–`3600000`)                          | No       | Timeout of one zizmor run in milliseconds; default `300000` (5 minutes). |
| `tools.zizmor.online`    | `boolean`                                         | No       | Opt-in network access for zizmor audits; default `false` (passes `--offline`). A token is only inherited from the environment, never read from this file. |
| `customChecks[].id`      | `string` (`^[a-z0-9][a-z0-9-]*$`)                  | Yes      | Stable name; the check appears in the report as `custom:<id>`. |
| `customChecks[].enabled` | `boolean`                                         | No       | Default `true`; `false` reports the check as `skipped`. |
| `customChecks[].profiles`| `("quick" \| "ci" \| "release")[]`                 | No       | Profiles that include the check; default `["ci", "release"]`. `quick` never runs custom checks. |
| `customChecks[].command` | `{ command: string, args?: string[] }`            | One of the two | Runs the executable directly, without a shell. |
| `customChecks[].packageScript` | `string`                                    | One of the two | Runs `run <script>` through the detected package manager (shell-based trusted code). |
| `customChecks[].cwd`     | `string`                                          | No       | Working directory relative to the project root and confined to it; default `.`. |
| `customChecks[].env.mode`| `"inherit" \| "allowlist"`                         | No       | `inherit` (default) passes the current environment; `allowlist` passes a minimal set plus `env.allow`. |
| `customChecks[].env.allow` | `string[]`                                      | No       | Variable names forwarded in `allowlist` mode. |
| `customChecks[].env.set` | `{ [name]: string }`                              | No       | Extra values merged last; they are never echoed into the report. |
| `customChecks[].timeoutMs` | `integer` (`1`–`3600000`)                        | No       | Timeout of one run in milliseconds; default `120000` (2 minutes). |
| `customChecks[].output`  | `"rvt-json" \| "exit-code"`                       | No       | How the result is read; default `exit-code`. |
| `customChecks[].severity`| severity ladder                                   | No       | Severity of the failure finding in `exit-code` mode; default `high`. |
| `customTools[].id`       | `string` (`^[a-z0-9][a-z0-9-]*$`)                  | Yes      | Stable name; the check appears as `tool:<id>`. `knip` and `trivy` are reserved. |
| `customTools[].enabled`  | `boolean`                                         | No       | Default `true`. |
| `customTools[].profiles` | `("quick" \| "ci" \| "release")[]`                 | No       | Profiles that include the tool; default `["ci", "release"]`. |
| `customTools[].command`  | `{ command: string, args?: string[] }`            | Yes      | Runs the scanner directly, without a shell. |
| `customTools[].cwd`      | `string`                                          | No       | Working directory relative to the project root and confined to it; default `.`. |
| `customTools[].env`      | `{ mode?, allow?, set? }`                          | No       | Same shape and defaults as `customChecks[].env`. |
| `customTools[].timeoutMs`| `integer` (`1`–`3600000`)                          | No       | Timeout of one run; default `120000`. |
| `customTools[].output`   | `"rvt-json" \| "sarif"`                            | Yes      | What the scanner emits on stdout. |
| `customTools[].severity` | severity ladder                                   | No       | Fallback severity for `rvt-json` findings that omit one; default `high`. |

Every object rejects unknown keys, and every rule entry accepts only `enabled`
(boolean) and `severity` (the severity ladder above). The `tools`,
`customChecks` and `customTools` sections are additive to v1: a config without
them keeps working, and `version` stays `1`. Custom check and tool ids must be
unique, each custom check needs exactly one of `command` and `packageScript`,
and a custom tool may not shadow the built-in `knip`/`trivy` ids.

## Example

```json
{
  "$schema": "./schema/rvt.config.schema.json",
  "version": 1,
  "ignore": {
    "paths": ["dist", "coverage"]
  },
  "check": {
    "profile": "ci",
    "failOn": "high",
    "rules": {
      "RVT-PKG-001": { "enabled": false },
      "RVT-WS-001": { "severity": "critical" }
    }
  },
  "tools": {
    "knip": {
      "enabled": "required",
      "profiles": ["ci", "release"],
      "timeoutMs": 600000
    },
    "trivy": {
      "profiles": ["ci"],
      "timeoutMs": 900000
    }
  },
  "customChecks": [
    {
      "id": "lint",
      "command": { "command": "node", "args": ["scripts/lint.mjs"] },
      "output": "rvt-json",
      "timeoutMs": 120000
    },
    {
      "id": "migrations",
      "packageScript": "db:check",
      "profiles": ["release"],
      "severity": "critical"
    }
  ],
  "customTools": [
    {
      "id": "my-scanner",
      "command": { "command": "node", "args": ["tools/scanner.mjs"] },
      "output": "sarif",
      "profiles": ["ci"]
    }
  ]
}
```

## Precedence

An explicit CLI flag wins over `rvt.config.json`, which wins over the built-in
default.

| Setting | CLI | Config | Default |
| --- | --- | --- | --- |
| profile | `--profile` | `check.profile` | `quick` |
| fail-on | `--fail-on` | `check.failOn` | `high` |
| rules | `--rule` | `check.rules` | profile selection |
| ignored paths | `--ignore` | `ignore.paths` | none |
| config file | `--config`, `--no-config` | location only | `<root>/rvt.config.json` |

- `--config <path>` replaces the default config location and `--no-config`
  ignores the project config entirely; passing both is a usage error (exit `2`).
- `ignore.paths` and repeatable `--ignore` are unioned.
- An explicit `--rule` overrides config rule selection; a rule disabled in
  config is reported as `skipped` with reason `disabled by config`.
- `--config`, `--no-config` and `--ignore` apply to `check`, `stack` and `sync`;
  `--profile`, `--fail-on` and `--rule` only affect `check`.

## Validation errors

The config is strict: unknown keys, wrong types and unknown rule IDs are errors,
never a silent fallback. RVT exits `2` with a JSON pointer into the file and a
hint, for example:

```text
rvt.config.json#/check/rules/RVT-XXX-999: unknown rule id
```

Paths in `ignore.paths`, `tools.knip.path`, `tools.trivy.path`, `tools.actionlint.path`,
`tools.zizmor.path`, `customChecks[].cwd`, `customTools[].cwd` and a `--config` path must
resolve inside the project root; an escaping entry is rejected with exit `2`.

## The inventory

`.rvt/stack.json` is a stable projection of the detected stack, with no absolute
root, evidence, ambiguity records or timestamps, so a committed inventory diffs
cleanly. Its `version` is the inventory format version (`1`) and `stack` holds:

- `languages`: language names.
- `packageManagers`: `{ name, version? }`.
- `workspaces`: `{ id, name?, kind, packageManager? }`.
- `applications`: `{ id, frameworks, runtime }`.
- `infrastructure`: `dockerfiles`, `composeFiles`, `githubWorkflows`.

`check` re-detects the stack and does not read the inventory; it exists for review
and for later stages.

## Precedence

An explicit CLI flag wins over the config, which wins over the built-in default:

- `--profile`, `--fail-on` and `--rule` override their config counterparts; an
  explicit `--rule` also overrides the config's rule selection.
- `ignore.paths` is unioned with repeatable `--ignore` instead of replacing it.
- `--config <path>` replaces the default location, `--no-config` ignores the file
  entirely, and passing both exits `2`. Paths in `--config` and `ignore.paths`
  must resolve inside the project root.

A rule disabled in the config is reported as `skipped` with reason
"disabled by config"; a severity override applies before the policy decides
whether a finding blocks the run.

## Commands

### `rvt init`

Detects the stack, prints a bounded summary and a suggested `package.json`
script (never written), and creates a minimal `{ "version": 1 }` config. It never
overwrites an existing file, and `--dry-run` prints the file instead of writing
it (stdout stays pure, so `rvt init --dry-run > rvt.config.json` is safe).

### `rvt sync`

Re-detects the stack, compares it with `.rvt/stack.json`, prints a human diff and
atomically writes the refreshed inventory. `--dry-run` prints the diff without
touching the filesystem (not even the `.rvt/` directory is created).

```bash
node bin/rvt.js sync
node bin/rvt.js sync --dry-run
```

Diff lines use `+` (added), `-` (removed) and `~` (changed). The command exits `0`
with or without changes and `2` on a config, detection or I/O error. A corrupted
inventory is a warning, not a failure: it is regenerated from detection, since
the file is fully generated. `rvt sync` never edits `rvt.config.json`.

## Inventory (`.rvt/stack.json`)

The inventory is a deliberate, stable projection of the detected stack. It has
no absolute root, no evidence, no ambiguity records and no timestamps, so a
committed diff only shows facts a reviewer can act on.

```json
{
  "version": 1,
  "stack": {
    "languages": ["javascript", "typescript"],
    "packageManagers": [{ "name": "pnpm", "version": "9.15.0" }],
    "workspaces": [{ "id": ".", "name": "web", "kind": "root", "packageManager": "pnpm" }],
    "applications": [{ "id": "apps/web", "frameworks": ["next"], "runtime": "node" }],
    "infrastructure": {
      "dockerfiles": ["Dockerfile"],
      "composeFiles": [],
      "githubWorkflows": [".github/workflows/ci.yml"]
    }
  }
}
```

Every array is canonically sorted and the document is serialized deterministically
(two-space indent, trailing newline). The file is fully generated: put user content
in `rvt.config.json`, not here. The `version` field gates future shape changes.

## Editor support

Set `$schema` to a path or URL of `rvt.config.schema.json` to get completion and
inline validation in editors that understand JSON Schema.
