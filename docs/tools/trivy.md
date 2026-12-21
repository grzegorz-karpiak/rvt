# Trivy integration

[Trivy](https://trivy.dev) finds vulnerabilities, secrets, misconfigurations and
license issues. RVT runs it as an external tool with the `vuln` and `secret`
scanners, normalizes its JSON report into contract-v1 findings and reports
every outcome honestly: a missing binary, a missing database or a broken run is
`unavailable` or `error`, never a pass. RVT never installs, updates or
configures Trivy, and never downloads or refreshes its database.

## Supported versions

`>=0.77 <1`, recorded in `src/core/registry/tools.ts` and shown by
`rvt tools list`. The version is probed with `trivy --version` on every run
that includes the tool; a version outside the range makes the check
`unavailable` with a reason, and a `required` tool then fails the run.

## Installation

Install Trivy yourself, following the instructions on
[trivy.dev](https://trivy.dev). RVT discovers the `trivy` executable on `PATH`
(with `PATHEXT` handling on Windows). If the binary has another name or
location, set `tools.trivy.path` in `rvt.config.json`: it is resolved against
the project root and must stay inside it.

## Vulnerability database

Trivy needs a local vulnerability database before it can scan. RVT never
downloads or updates it: every run passes `--skip-db-update`. Download it once,
explicitly:

```bash
trivy fs --download-db-only
```

Trivy keeps the database in its own cache directory (outside the project
tree), so RVT never writes to the project. When the database is missing, the
check is `unavailable` with the download hint above, never a pass.
`rvt tools list` shows the database version and last update time when
`trivy --version` prints them: only what Trivy exposes is recorded (D-005),
never an invented field. The JSON report carries no database metadata.

## Configuration

All settings live under `tools.trivy` (see [configuration](../config.md)):

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `"auto"` | `auto`, `required`, `disabled`; `true`/`false` alias `required`/`disabled`. |
| `path` | unset | Executable relative to the project root, confined to it. |
| `profiles` | `["ci", "release"]` | Profiles that include Trivy. |
| `timeoutMs` | `600000` | Timeout of one run (1–3 600 000 ms). |

The `quick` profile never runs external tools, so Trivy is reported as
`skipped` there with the profile as the reason. With `auto` a missing tool is a
warning; with `required` it makes the run `incomplete` and exits `2`; `disabled`
reports `skipped` with `disabled by configuration`.

## Invocation

RVT runs Trivy once at the project root, targeting `.` so artifact names in the
report stay relative and deterministic:

```text
trivy fs --scanners vuln,secret --format json --no-progress --quiet \
  --skip-db-update --skip-check-update --skip-version-check \
  --disable-telemetry --exit-code 0 --timeout <Ns> .
```

- No shell is involved and no arguments are interpolated.
- `--skip-db-update`, `--skip-check-update`, `--skip-version-check` and
  `--disable-telemetry` keep the run offline: RVT never touches the network.
- `--exit-code 0` keeps the exit code at `0` even with findings, so a non-zero
  exit is always an operational signal, never "has findings".
- `--timeout` receives `tools.trivy.timeoutMs` rounded up to whole seconds; the
  process cap uses the same value.
- stdin is closed; stdout and stderr are captured and never streamed.

## Exit codes and failures

| Trivy result | RVT behavior |
| --- | --- |
| exit `0` with a valid JSON report | Report parsed; findings mapped. |
| exit `0` without valid JSON | `error` (`RVT_PARSE_ERROR`), never an empty pass. |
| non-zero exit when the database is missing | `unavailable` with the `trivy fs --download-db-only` hint. |
| any other non-zero exit, or killed by a signal | `error` with the code, a redacted stderr excerpt and a hint. |
| executable missing | `unavailable` with an install hint. |
| timeout | `error` (`RVT_PROCESS_TIMEOUT`). |
| output over the cap | `error` (`RVT_OUTPUT_LIMIT`). |
| interrupted (SIGINT) | `error` (`RVT_PROCESS_INTERRUPTED`); `rvt check` exits `130`. |

Limits of one run: 16 MiB stdout, 1 MiB stderr and the configured timeout
(10 minutes by default). The process tree is killed on timeout, overflow and
interrupt; see [process execution](../process-execution.md).

## Report mapping

The report is validated strictly: `SchemaVersion` must be `2`; `Results`
absent or null is a valid empty report; every result needs a `Target`; every
vulnerability a `VulnerabilityID` and every secret a `RuleID`. Anything else is
`RVT_PARSE_ERROR`, never an empty pass.

Each vulnerability and each secret becomes one finding with `checkId`/`ruleId`
`tool:trivy` and a native rule id, so nothing Trivy reported is lost:

| Trivy entry | Native rule id | Kept fields |
| --- | --- | --- |
| vulnerability | `trivy:<VulnerabilityID>` | `PkgName`, `InstalledVersion`, `FixedVersion`, `Severity`; location = `Target` |
| secret | `trivy:secret:<RuleID>` | `Category`, `Severity`, `StartLine`, `EndLine`; location = `Target` and line |

`Match` and `Code` are never read: they repeat the secret value, so they cannot
leak into any output. Severity names map `CRITICAL`→critical, `HIGH`→high,
`MEDIUM`→medium, `LOW`→low, `UNKNOWN`→info; an unrecognized name falls back to
info, never upward. Positions are kept 1-based and invalid ones are dropped.

## Status mapping

| Situation | `tool:trivy` status |
| --- | --- |
| Trivy ran and reported findings | `failed` |
| Trivy ran and reported nothing | `passed` |
| Trivy missing, unsupported or without a database | `unavailable` |
| Trivy crashed, printed garbage, timed out or was interrupted | `error` |
| Not selected by profile or disabled | `skipped` |

Trivy applies to every project (secrets can leak into any tree), so it is never
`not_applicable`. Findings block the run only at or above `--fail-on`; warnings
from `unavailable`/`error`/`skipped` never turn into a pass.

## Commands

```bash
node bin/rvt.js tools list          # readiness, version and database metadata
node bin/rvt.js tools check         # exits 2 only when a required tool is unready
node bin/rvt.js check --profile ci  # runs Trivy when ci includes it
```

`rvt tools list` and `rvt tools check` accept `--root`, `--format
terminal|json`, `--output` and `--color`; `check` accepts `--config` and
`--no-config` like the other commands.

## Limitations

- One run at the root: per-workspace runs are not implemented yet.
- Only the `vuln` and `secret` scanners are enabled; misconfiguration, license
  and image scanning are out of scope.
- The JSON shape is validated strictly: a Trivy release that changes it fails
  as `RVT_PARSE_ERROR` instead of silently reporting fewer findings.
- The database is an external input: findings depend on its version, which is
  why the metadata is recorded. RVT never updates it.
- The version probe adds one short process per run that includes Trivy.
- RVT does not manage Trivy's installation, configuration or database;
  everything Trivy decides is visible only through its JSON report, exit code
  and `--version` output.
