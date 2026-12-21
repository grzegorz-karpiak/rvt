# Knip integration

[Knip](https://knip.dev) finds unused files, dependencies, exports and types in
JavaScript/TypeScript projects. RVT runs it as an external tool, normalizes its
JSON report into contract-v1 findings and reports every outcome honestly: a
missing or broken Knip is `unavailable` or `error`, never a pass. RVT never
installs, updates or configures Knip.

## Supported versions

`>=5 <7` (Knip 5 and 6), recorded in `src/core/registry/tools.ts` and shown by
`rvt tools list`. The version is probed with `knip --version` on every run that
includes the tool; a version outside the range makes the check `unavailable`
with a reason, and a `required` tool then fails the run.

## Installation

Install Knip yourself, for example as a project dev dependency:

```bash
pnpm add -D knip
npm install --save-dev knip
```

RVT discovers the executable on `PATH` (with `PATHEXT` handling on Windows). If
the binary has another name or location, set `tools.knip.path` in
`rvt.config.json`: it is resolved against the project root and must stay inside
it.

## Configuration

All settings live under `tools.knip` (see [configuration](../config.md)):

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `"auto"` | `auto`, `required`, `disabled`; `true`/`false` alias `required`/`disabled`. |
| `path` | unset | Executable relative to the project root, confined to it. |
| `profiles` | `["ci", "release"]` | Profiles that include Knip. |
| `timeoutMs` | `300000` | Timeout of one run (1–3 600 000 ms). |

The `quick` profile never runs external tools, so Knip is reported as `skipped`
there with the profile as the reason. With `auto` a missing tool is a warning;
with `required` it makes the run `incomplete` and exits `2`; `disabled` reports
`skipped` with `disabled by configuration`.

## Invocation

RVT runs Knip once at the project root, never per workspace:

```text
knip --reporter json --no-progress --no-config-hints
```

- No shell is involved and no arguments are interpolated.
- No `--config` is passed: your own Knip configuration is respected. Point the
  run elsewhere by configuring Knip itself.
- stdin is closed; stdout and stderr are captured and never streamed.

## Exit codes and failures

| Knip result | RVT behavior |
| --- | --- |
| exit `0` or `1` with a valid JSON report | Report parsed; findings mapped (exit `1` just means Knip found issues). |
| exit `0` or `1` without valid JSON | `error` (`RVT_PARSE_ERROR`), never an empty pass. |
| exit `2` or higher, or killed by a signal | `error` with the code, a redacted stderr excerpt and a hint. |
| executable missing | `unavailable` with an install hint. |
| timeout | `error` (`RVT_PROCESS_TIMEOUT`). |
| output over the cap | `error` (`RVT_OUTPUT_LIMIT`). |
| interrupted (SIGINT) | `error` (`RVT_PROCESS_INTERRUPTED`); `rvt check` exits `130`. |

Limits of one run: 16 MiB stdout, 1 MiB stderr and the configured timeout
(5 minutes by default). The process tree is killed on timeout, overflow and
interrupt; see [process execution](../process-execution.md).

## Report mapping

Each Knip issue becomes one finding with `checkId`/`ruleId` `tool:knip` and the
native rule id `knip:<issue type>` (for example `knip:unlisted`), so nothing Knip
reported is lost.

| Knip issue type | Severity |
| --- | --- |
| `unlisted`, `unresolved`, `binaries` | high |
| `dependencies`, `devDependencies`, `optionalPeerDependencies`, `files` | medium |
| `exports`, `types`, `enumMembers`, `namespaceMembers`, `duplicates`, `subpaths`, `catalog`, `catalogReferences` | low |
| anything else | info |

Knip reports 1-based positions; RVT keeps them 1-based and drops invalid ones
instead of clamping them. `suppressed` issues are not reported. Evidence holds
the issue type, the reportable name and the parent key, bounded to 200
characters per value.

## Status mapping

| Situation | `tool:knip` status |
| --- | --- |
| Knip ran and reported issues | `failed` |
| Knip ran and reported nothing | `passed` |
| Knip missing or unsupported | `unavailable` |
| Knip crashed, printed garbage, timed out or was interrupted | `error` |
| Not selected by profile or disabled | `skipped` |
| Project is not JavaScript/TypeScript | `not_applicable` |

Findings block the run only at or above `--fail-on`; warnings from
`unavailable`/`error`/`skipped` never turn into a pass.

## Commands

```bash
node bin/rvt.js tools list                       # readiness of every tool
node bin/rvt.js tools check                      # exits 2 only when a required tool is unready
node bin/rvt.js check --profile ci               # runs Knip when CI includes it
node bin/rvt.js check --rule RVT-PKG-001         # --rule filters rules; name tool:<id> to run only that tool
```

`rvt tools list` and `rvt tools check` accept `--root`, `--format
terminal|json`, `--output` and `--color`; `check` accepts `--config` and
`--no-config` like the other commands.

## Limitations

- One run at the root: per-workspace runs are not implemented yet.
- The JSON shape is validated strictly: a Knip release that changes it fails as
  `RVT_PARSE_ERROR` instead of silently reporting fewer findings.
- The version probe adds one short process per run that includes Knip.
- RVT does not manage Knip's installation, configuration, plugins or network
  behavior; everything Knip decides is visible only through its JSON report and
  exit code.
