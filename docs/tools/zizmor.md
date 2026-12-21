# zizmor integration

[zizmor](https://github.com/zizmorcore/zizmor) audits GitHub Actions workflow files for security problems: template injection, credential persistence, unpinned actions, excessive permissions and more. RVT runs it as an external tool, normalizes its JSON v1 output into contract-v1 findings and reports every outcome honestly: a missing or broken zizmor is `unavailable` or `error`, never a pass. RVT never installs, updates or configures zizmor.

## Supported versions

`>=1 <2` (zizmor releases are 1.x), recorded in `src/core/registry/tools.ts` and shown by `rvt tools list`. The range is pinned from the recorded real zizmor 1.33.1 run. The version is probed with `zizmor --version` on every run that includes the tool; a version outside the range makes the check `unavailable` with a reason, and a `required` tool then fails the run.

## Installation

Install zizmor yourself, from the [release binaries](https://github.com/zizmorcore/zizmor/releases), with pipx/uv, Homebrew or Cargo:

```bash
pipx install zizmor        # or: uv tool install zizmor
brew install zizmor        # or: cargo install zizmor
```

RVT discovers the executable on `PATH` (with `PATHEXT` handling on Windows). If the binary has another name or location, set `tools.zizmor.path` in `rvt.config.json`: it is resolved against the project root and must stay inside it.

## Configuration

All settings live under `tools.zizmor` (see [configuration](../config.md)):

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `"auto"` | `auto`, `required`, `disabled`; `true`/`false` alias `required`/`disabled`. |
| `path` | unset | Executable relative to the project root, confined to it. |
| `profiles` | `["ci", "release"]` | Profiles that include zizmor. |
| `timeoutMs` | `300000` | Timeout of one run (1–3 600 000 ms). |
| `online` | `false` | Opt-in network access: `false` passes `--offline`, `true` drops it. |

The `quick` profile never runs external tools, so zizmor is reported as `skipped` there with the profile as the reason. With `auto` a missing tool is a warning; with `required` it makes the run `incomplete` and exits `2`; `disabled` reports `skipped` with `disabled by configuration`.

### Online mode

Offline is the default and the only mode RVT promises to be deterministic. `online: true` is an explicit opt-in to network access: zizmor may consult GitHub's API (for example to audit remote actions) and can be much slower. A token is **only inherited from the environment** (`GH_TOKEN`, `GITHUB_TOKEN` or `ZIZMOR_GITHUB_TOKEN`, as zizmor reads them); RVT never sets one and never reads a token from `rvt.config.json`. In offline mode no token is needed at all.

## Invocation

RVT runs zizmor once at the project root, only when GitHub workflows were discovered:

```text
zizmor --format=json-v1 --offline .
```

- `--format=json-v1` selects the stable machine-readable document; `--offline` disables every online audit and remote input.
- With `online: true` the `--offline` flag is dropped; nothing else changes.
- No shell is involved, no arguments are interpolated, stdin is closed; stdout and stderr are captured and never streamed. zizmor's progress logs go to stderr and are not part of the report.

## Exit codes and failures

| zizmor result | RVT behavior |
| --- | --- |
| exit `0` with `[]` | Report parsed as clean; check `passed`. |
| exit `11`–`14` with a valid document | Findings parsed and mapped (the codes encode the highest severity found). |
| exit `11`–`14` with no findings | `error` (`RVT_PARSE_ERROR`), the code and the document disagree. |
| exit `1` or `2` | `error` with the code, a redacted stderr excerpt and a hint. |
| exit `3` (no inputs collected) | `error`: applicability already proved workflows exist, so this is an inconsistency. |
| empty stdout in JSON mode | `error`, never an empty pass. |
| executable missing | `unavailable` with an install hint. |
| timeout | `error` (`RVT_PROCESS_TIMEOUT`). |
| output over the cap | `error` (`RVT_OUTPUT_LIMIT`). |
| interrupted (SIGINT) | `error` (`RVT_PROCESS_INTERRUPTED`); `rvt check` exits `130`. |

Limits of one run: 16 MiB stdout, 1 MiB stderr and the configured timeout (5 minutes by default). The process tree is killed on timeout, overflow and interrupt; see [process execution](../process-execution.md).

## Report mapping

Every `Primary` location of a finding becomes one finding with `checkId`/`ruleId` `tool:zizmor` and the native rule id `zizmor:<audit>` (for example `zizmor:artipacked`), so nothing zizmor reported is lost. `Related` and `Hidden` locations repeat context the primary already carries and are not turned into extra findings; a finding without a primary location is still reported, without one.

| zizmor `determinations.severity` | Severity |
| --- | --- |
| `Critical` | critical |
| `High` | high |
| `Medium` | medium |
| `Low` | low |
| `Informational` | info |
| anything else | medium |

zizmor rows and columns are 0-based; RVT normalizes them to 1-based and drops invalid values instead of clamping them (a whole-file finding at row `0` becomes line `1`). The message is the location annotation, or the audit description when there is none; it is bounded and redacted. Evidence holds the audit id and confidence. Code excerpts (`feature`, `comments`) are never read.

## Status mapping

| Situation | `tool:zizmor` status |
| --- | --- |
| zizmor ran and reported findings | `failed` |
| zizmor ran and reported nothing | `passed` |
| zizmor missing or unsupported | `unavailable` |
| zizmor crashed, printed garbage, timed out or was interrupted | `error` |
| Not selected by profile or disabled | `skipped` |
| No GitHub workflows in the project | `not_applicable` |

Findings block the run only at or above `--fail-on`; warnings from `unavailable`/`error`/`skipped` never turn into a pass.

## Commands

```bash
node bin/rvt.js tools list                       # readiness of every tool
node bin/rvt.js tools check                      # exits 2 only when a required tool is unready
node bin/rvt.js check --profile ci               # runs zizmor when CI includes it
node bin/rvt.js check --rule RVT-CI-001          # --rule filters rules; name tool:<id> to run only that tool
```

`rvt tools list` and `rvt tools check` accept `--root`, `--format terminal|json`, `--output` and `--color`; `check` accepts `--config` and `--no-config` like the other commands.

## Limitations

- One run at the root: per-job or per-workspace runs are not implemented.
- The JSON v1 shape is validated strictly: a zizmor release that changes it fails as `RVT_PARSE_ERROR` instead of silently reporting fewer findings.
- Only the default persona is used; custom personas are not exposed.
- Online mode is a documented opt-in, never a default, and RVT does not provision tokens.
- The version probe adds one short process per run that includes zizmor.
- RVT does not manage zizmor's installation or configuration; everything zizmor decides is visible only through its JSON output and exit code.
