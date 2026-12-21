# RVT - Release Verification Toolkit

**Deterministic verification for agent-driven development.**

RVT is a lightweight, local-first verification toolkit for JavaScript and TypeScript applications. It combines built-in deterministic checks, maintained integrations with established tools, and user-defined checks behind one CLI, an agent-friendly JSON interface and CI/CD workflows.

RVT is the verifier, not the implementer: coding agents make changes, RVT independently checks them against explicit rules, and developers stay in control. RVT itself uses no LLM, AI API or remote inference.

## Quick start

Requirements: Node.js 22 or newer and pnpm 12.29.0.

```bash
pnpm install
pnpm build
node bin/rvt.js --help
```

The package is not published yet, so run the CLI from a checkout with `node bin/rvt.js` (or just `rvt` when the binary is on your `PATH`).

## Usage

`rvt check` verifies the project in the current directory, or in `--root <dir>`:

```bash
node bin/rvt.js check
node bin/rvt.js check --root fixtures/basic-ts
node bin/rvt.js check --root fixtures/pkg-invalid --fail-on medium
node bin/rvt.js check --format json --output report.json
```

Example output for a healthy project:

```text
RVT 0.1.0  profile=quick  fail-on=high  project=basic-ts (npm)
Stack: JavaScript, TypeScript

Checks: 3 passed, 1 not applicable
Findings: none

NOT APPLICABLE  builtin:RVT-WS-001  no workspace declaration detected

Result: PASSED  exit 0
```

### Options

Global options are accepted before or after the command (`rvt --root x check` and `rvt check --root x` are equivalent).

| Option | Values | Default | Meaning |
| --- | --- | --- | --- |
| `-r, --root <dir>` | directory | current directory | project root |
| `-f, --format <fmt>` | `terminal`, `json`, `sarif` | `terminal` | output format; `sarif` is available for `rvt check` |
| `-o, --output <file>` | file path | stdout | write the report to a file (stdout stays empty) |
| `--color <mode>` | `auto`, `always`, `never` | `auto` | color mode; JSON output is never colored |
| `--fail-on <severity>` | `info`, `low`, `medium`, `high`, `critical` | `high` | lowest severity that blocks the run |
| `--profile <name>` | `quick`, `ci`, `release` | `quick` | check profile (see [profiles](./docs/profiles.md)) |
| `--rule <id>` | rule id, repeatable | all profile rules | run only the given rules (built-in or `custom:<id>`); the others are reported as `skipped` |
| `--no-custom` | flag | off | skip every custom check and custom tool, even one named by `--rule` |

`--profile`, `--rule` and `--no-custom` only affect `rvt check`.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | verification completed, nothing blocking |
| `1` | at least one blocking finding |
| `2` | no trustworthy result: usage error, unsupported project, refused format or I/O failure |
| `130` | interrupted (SIGINT) |

`rvt stack` never exits `1`: ambiguity is reported as a result, with exit `0`.

### Stack inspection

`rvt stack` prints the detected stack with evidence:

```bash
node bin/rvt.js stack
node bin/rvt.js stack --root fixtures/monorepo-pnpm
node bin/rvt.js stack --root fixtures/monorepo-pnpm --format json
node bin/rvt.js stack --ignore "apps/legacy" --ignore "**/generated"
node bin/rvt.js stack --format json --output stack.json
```

The terminal report lists package managers, workspaces, applications with their framework evidence, infrastructure files and ambiguity records. `--format json` prints the bare `StackModel` as exactly one document (no result envelope, since no checks run); `rvt check --format json` embeds the same model under `stack`.

`rvt stack` accepts `--root`, `--format terminal|json`, `--output`, `--color` and repeatable `--ignore <glob>` (the ignore option must follow the `stack` command). `--format sarif` is refused with exit code 2. Ignore globs are root-relative POSIX patterns; absolute paths and `..` escapes are rejected. See [stack detection](./docs/stack-detection.md) for the signals, ignore policy and ambiguity rules.

## Configuration

RVT runs with zero configuration. An optional `rvt.config.json` at the project root narrows what runs:

```bash
node bin/rvt.js init                       # write a minimal config
node bin/rvt.js init --dry-run              # preview only
node bin/rvt.js sync                       # refresh .rvt/stack.json
node bin/rvt.js sync --dry-run              # diff without writing
node bin/rvt.js check --config ./ci.json    # explicit config
node bin/rvt.js check --no-config           # ignore the project config
```

An explicit CLI flag wins over the config, which wins over the default. `ignore.paths` is unioned with `--ignore`, a rule disabled in the config is reported as `skipped`, and `--config`/`--no-config` apply to `check`, `stack` and `sync`. `init` never overwrites an existing file, `sync` writes `.rvt/stack.json` atomically and `--dry-run` writes nothing. See [configuration](./docs/config.md) for the schema, precedence and inventory format.

## Rules

`rvt rules list` prints every registered rule with its category, severity, version since which it exists and applicability; `rvt rules show <id>` adds the description, rationale, detection and limitations. An unknown id exits `2` with the known ids on stderr. Both commands accept `--format terminal|json`, `--output` and `--color`.

```bash
node bin/rvt.js rules list
node bin/rvt.js rules show RVT-PKG-002
node bin/rvt.js rules list --format json
```

- [`RVT-PKG-001`](./docs/rules/RVT-PKG-001.md) - invalid package manifest structure. Severity `medium` by default, so it does not block under the default `--fail-on high`.
- [`RVT-PKG-002`](./docs/rules/RVT-PKG-002.md) - conflicting package-manager lockfiles in one directory. Severity `high` by default, so it blocks under the default `--fail-on high`.
- [`RVT-PKG-003`](./docs/rules/RVT-PKG-003.md) - a Node version declaration (`.nvmrc`, `.node-version`) that does not satisfy `engines.node`. Severity `medium` by default.
- [`RVT-WS-001`](./docs/rules/RVT-WS-001.md) - workspace declaration inconsistency (duplicate package names, empty globs, dangling `workspace:` dependencies). Severity `medium` by default; `not applicable` when no workspace is declared.
- [`RVT-ENV-001`](./docs/rules/RVT-ENV-001.md) - an environment variable referenced in JS/TS code that is missing from `.env.example`. Severity `medium` by default; dynamic access is a note, not a finding.
- [`RVT-ENV-002`](./docs/rules/RVT-ENV-002.md) - a Docker Compose environment key that is missing from `.env.example`. Severity `medium` by default; values are never read.
- [`RVT-DOCKER-001`](./docs/rules/RVT-DOCKER-001.md) - container port declarations disagree: app listen port, final-stage `EXPOSE` and Compose ports share no port. Severity `high` by default.
- [`RVT-DOCKER-002`](./docs/rules/RVT-DOCKER-002.md) - the final Dockerfile stage runs an artifact it never copies or generates. Severity `high` by default.
- [`RVT-DOCKER-003`](./docs/rules/RVT-DOCKER-003.md) - Compose references a missing build context, Dockerfile, `depends_on` service or `env_file`. Severity `high` by default; referenced files are never opened.
- [`RVT-DOCKER-004`](./docs/rules/RVT-DOCKER-004.md) - a healthcheck binary the final stage neither installs nor copies. Severity `high` by default; unknown base images never fire.
- [`RVT-CI-001`](./docs/rules/RVT-CI-001.md) - a workflow step runs a package-manager script the nearest `package.json` does not define. Severity `high` by default.
- [`RVT-CI-002`](./docs/rules/RVT-CI-002.md) - a workflow Node version (`actions/setup-node` or matrix) that does not satisfy `engines.node`. Severity `medium` by default; `lts/*` and `${{ }}` are notes, not findings.

## Tools

`rvt check` can run external tools alongside the built-in rules. Knip, Trivy, actionlint and zizmor are integrated:

```bash
node bin/rvt.js tools list        # readiness: path, version, supported range
node bin/rvt.js tools check       # exit 2 only when a required tool is unready
node bin/rvt.js check --profile ci
```

Tools are configured under `tools.knip`, `tools.trivy`, `tools.actionlint` and `tools.zizmor` in `rvt.config.json` (activation `auto`, `required` or `disabled`, executable path, profiles and timeout; zizmor also has the `online` opt-in, offline by default); the `quick` profile never runs external tools. A missing tool or database is reported as `unavailable`, never as a pass, and a `required` tool that cannot run makes the run `incomplete` (exit `2`). See [Knip integration](./docs/tools/knip.md), [Trivy integration](./docs/tools/trivy.md), [actionlint integration](./docs/tools/actionlint.md), [zizmor integration](./docs/tools/zizmor.md) and [process execution](./docs/process-execution.md).

## Custom checks

Projects can declare their own checks under `customChecks` in `rvt.config.json`. Each entry runs a local command (no shell) or a package script with a timeout, a bounded output and a confined working directory, and appears in the report as `custom:<id>`:

```bash
node bin/rvt.js check --profile ci
node bin/rvt.js check --profile ci --rule custom:timeout
node bin/rvt.js check --profile ci --no-custom
```

`output: "rvt-json"` reads a strict `{ "findings": [...] }` document from stdout; the default `exit-code` mode turns a non-zero exit into one finding. The `quick` profile never runs custom checks, a timeout or invalid payload is an `error` (never a pass), and stdout/stderr are redacted before they reach the report. Custom checks are trusted local code: RVT bounds them but does not sandbox them. See [custom checks](./docs/custom-checks.md).

## Custom tools and SARIF

Any local scanner that emits RVT JSON or SARIF 2.1.0 can be plugged in under `customTools`, and `rvt check` can export its own report as SARIF for code scanning:

```bash
node bin/rvt.js check --profile ci
node bin/rvt.js check --profile ci --format sarif --output rvt.sarif
```

Custom tools appear as `tool:<id>`, run in the `ci`/`release` profiles only, and keep the original scanner name and native rule id in the findings. SARIF input is strict: an unsupported version or malformed document is an `error`, never an empty pass. The exported SARIF 2.1.0 document validates against the official schema and carries stable fingerprints plus the source metadata of every finding (only findings with a real location can be represented). See [custom tools](./docs/custom-tools.md) and [output formats](./docs/output-formats.md).

## Documentation

- [`docs/config.md`](./docs/config.md) - configuration schema, precedence, commands and the inventory
- [`docs/stack-detection.md`](./docs/stack-detection.md) - stack signals, ignore policy and ambiguity rules
- [`docs/profiles.md`](./docs/profiles.md) - profiles, rule selection, check statuses and exit codes
- [`docs/environment-checks.md`](./docs/environment-checks.md) - the environment contract, what is never read and the ENV rules' limits
- [`docs/docker-checks.md`](./docs/docker-checks.md) - the Docker/Compose cross-layer rules, shared parsing and limits
- [`docs/ci-checks.md`](./docs/ci-checks.md) - the GitHub Actions CI rules, workflow parsing and limits
- [`docs/custom-checks.md`](./docs/custom-checks.md) - custom checks: configuration, output contract, environment modes and limits
- [`docs/custom-tools.md`](./docs/custom-tools.md) - custom tools: SARIF and RVT JSON ingestion, source metadata and statuses
- [`docs/output-formats.md`](./docs/output-formats.md) - terminal, JSON envelope and SARIF export, and determinism
- [`docs/tools/knip.md`](./docs/tools/knip.md) - Knip integration: versions, configuration, mapping and limits
- [`docs/tools/trivy.md`](./docs/tools/trivy.md) - Trivy integration: scanners, database lifecycle, mapping and limits
- [`docs/tools/actionlint.md`](./docs/tools/actionlint.md) - actionlint integration: versions, configuration, JSONL mapping and limits
- [`docs/tools/zizmor.md`](./docs/tools/zizmor.md) - zizmor integration: offline default, online opt-in, JSON v1 mapping and limits
- [`docs/process-execution.md`](./docs/process-execution.md) - the process boundary, failure codes and redaction
- [`planning/implementation-plan.md`](./planning/implementation-plan.md) - recommendation, decisions and document index
- [`planning/implementation-stages.md`](./planning/implementation-stages.md) - authoritative short vertical stages
- [`planning/mvp-scope.md`](./planning/mvp-scope.md) - MVP in/out scope
- [`docs/initial/README.md`](./docs/initial/README.md) - product definition and requirements
- [`AGENTS.md`](./AGENTS.md) - repository rules for humans and agents

## Development

Requirements: Node.js 22 or newer and pnpm 12.29.0.

```bash
pnpm install
pnpm build      # compile to dist/
pnpm test       # build, then run the vitest suite
pnpm lint       # biome lint
pnpm format     # biome format --write
pnpm typecheck  # tsc --noEmit
```

## License

RVT is licensed under the Apache License 2.0.

Copyright 2026 Grzegorz Karpiak.

See the [LICENSE](./LICENSE) file for the full license text.
