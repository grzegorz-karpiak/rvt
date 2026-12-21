# actionlint integration

[actionlint](https://github.com/rhysd/actionlint) statically checks GitHub Actions workflow files: syntax, expressions, runner labels, action inputs and, when available, shellcheck/pyflakes on `run` scripts. RVT runs it as an external tool, normalizes its JSONL output into contract-v1 findings and reports every outcome honestly: a missing or broken actionlint is `unavailable` or `error`, never a pass. RVT never installs, updates or configures actionlint.

## Supported versions

`>=1 <2` (actionlint releases are 1.x), recorded in `src/core/registry/tools.ts` and shown by `rvt tools list`. The version is probed with `actionlint --version` on every run that includes the tool; a version outside the range makes the check `unavailable` with a reason, and a `required` tool then fails the run.

## Installation

Install actionlint yourself, from the [release binaries](https://github.com/rhysd/actionlint/releases) or with Go:

```bash
go install github.com/rhysd/actionlint/cmd/actionlint@latest
```

RVT discovers the executable on `PATH` (with `PATHEXT` handling on Windows). If the binary has another name or location, set `tools.actionlint.path` in `rvt.config.json`: it is resolved against the project root and must stay inside it.

## Configuration

All settings live under `tools.actionlint` (see [configuration](../config.md)):

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `"auto"` | `auto`, `required`, `disabled`; `true`/`false` alias `required`/`disabled`. |
| `path` | unset | Executable relative to the project root, confined to it. |
| `profiles` | `["ci", "release"]` | Profiles that include actionlint. |
| `timeoutMs` | `300000` | Timeout of one run (1–3 600 000 ms). |

The `quick` profile never runs external tools, so actionlint is reported as `skipped` there with the profile as the reason. With `auto` a missing tool is a warning; with `required` it makes the run `incomplete` and exits `2`; `disabled` reports `skipped` with `disabled by configuration`.

## Invocation

RVT runs actionlint once at the project root, only when GitHub workflows were discovered:

```text
actionlint -format "{{json .}}" -no-color -shellcheck= -pyflakes=
```

- `{{json .}}` emits one JSON record per line (JSONL); `-no-color` keeps it plain.
- shellcheck and pyflakes are disabled because RVT must not depend on their presence. A user who wants them runs actionlint by hand.
- No `-config-file` is passed: actionlint reads your own `.github/actionlint.yaml` configuration. Point the run elsewhere by configuring actionlint itself.
- No shell is involved, no arguments are interpolated, stdin is closed; stdout and stderr are captured and never streamed.

## Exit codes and failures

| actionlint result | RVT behavior |
| --- | --- |
| exit `0` with no output | Report parsed as clean; check `passed`. |
| exit `0` or `1` with valid JSONL | Records parsed and mapped (exit `1` means actionlint found problems). |
| exit `1` without output | `error` (`RVT_PARSE_ERROR`), never an empty pass. |
| exit `2` or higher, or killed by a signal | `error` with the code, a redacted stderr excerpt and a hint. |
| executable missing | `unavailable` with an install hint. |
| timeout | `error` (`RVT_PROCESS_TIMEOUT`). |
| output over the cap | `error` (`RVT_OUTPUT_LIMIT`). |
| interrupted (SIGINT) | `error` (`RVT_PROCESS_INTERRUPTED`); `rvt check` exits `130`. |

Limits of one run: 4 MiB stdout, 1 MiB stderr and the configured timeout (5 minutes by default). The process tree is killed on timeout, overflow and interrupt; see [process execution](../process-execution.md).

## Report mapping

Each JSONL record becomes one finding with `checkId`/`ruleId` `tool:actionlint` and the native rule id `actionlint:<kind>` (for example `actionlint:expression`), so nothing actionlint reported is lost. A record without a `kind` keeps the native id `actionlint`.

| actionlint kind | Severity | Title |
| --- | --- | --- |
| `syntax-check`, `expression` | high | Workflow syntax error / Workflow expression error |
| `shellcheck`, `pyflakes` | medium | Workflow shell/Python script issue |
| anything else | medium | Workflow issue |

actionlint reports 1-based positions; RVT keeps them 1-based and drops invalid ones instead of clamping them. The `message` is bounded and redacted, `snippet` is never read, and evidence holds the kind, bounded to 200 characters per value.

## Status mapping

| Situation | `tool:actionlint` status |
| --- | --- |
| actionlint ran and reported problems | `failed` |
| actionlint ran and reported nothing | `passed` |
| actionlint missing or unsupported | `unavailable` |
| actionlint crashed, printed garbage, timed out or was interrupted | `error` |
| Not selected by profile or disabled | `skipped` |
| No GitHub workflows in the project | `not_applicable` |

Findings block the run only at or above `--fail-on`; warnings from `unavailable`/`error`/`skipped` never turn into a pass.

## Commands

```bash
node bin/rvt.js tools list                       # readiness of every tool
node bin/rvt.js tools check                      # exits 2 only when a required tool is unready
node bin/rvt.js check --profile ci               # runs actionlint when CI includes it
node bin/rvt.js check --rule RVT-CI-001          # --rule filters rules; name tool:<id> to run only that tool
```

`rvt tools list` and `rvt tools check` accept `--root`, `--format terminal|json`, `--output` and `--color`; `check` accepts `--config` and `--no-config` like the other commands.

## Limitations

- One run at the root: per-job or per-workspace runs are not implemented.
- shellcheck and pyflakes integration is disabled by design; actionlint reports their findings only when a user runs it directly.
- The JSONL shape is validated strictly: an actionlint release that changes it fails as `RVT_PARSE_ERROR` instead of silently reporting fewer findings.
- The version probe adds one short process per run that includes actionlint.
- RVT does not manage actionlint's installation or its own configuration; everything actionlint decides is visible only through its JSONL output and exit code.
