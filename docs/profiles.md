# Profiles

`rvt check` runs the checks a profile selects. `--profile <name>` picks one; the default is `quick`. The profile is recorded in the report: `run.profile` in JSON and `profile=...` in the terminal header.

## What each profile includes

Per D-104:

| Profile | Built-in rules | External tools | Custom checks |
| --- | --- | --- | --- |
| `quick` (default) | yes | no | none |
| `ci` | yes | yes | CI custom checks |
| `release` | yes | yes | CI and release custom checks |

The registry currently contains built-in rules only, so all three profiles run the same checks; the difference becomes visible when tool and custom checks land (stages 5 and 9). A rule excluded by a profile is reported as `skipped` with the reason `not included in profile "<name>"`, never dropped.

## Selecting rules

`--rule <id>` (repeatable) restricts the run to those checks. Ids are built-in rule ids, `custom:<id>` custom checks and `tool:<id>` tools; naming a `tool:<id>` narrows the tool set to the named tools, while a `--rule` without any tool id leaves tools profile-driven. The profile still applies, and every other check is reported as `skipped` with the reason `not selected by --rule`. An explicit `--rule` overrides config disablement for the named check, except `--no-custom` for custom checks and tools. An unknown id is a usage error: exit 2 with the known ids on stderr.

`--fail-on <severity>` sets the lowest severity that blocks (default `high`). It only decides whether a finding is blocking; it never turns a check that did not run into a pass.

## Check statuses

| Status | Meaning | Produced today by |
| --- | --- | --- |
| `passed` | executed, no policy-relevant problem | built-in rules |
| `failed` | executed, produced at least one finding | built-in rules |
| `skipped` | intentionally not run | profile or `--rule` selection |
| `not_applicable` | evidence says the check does not apply | `RVT-WS-001` when no workspace is declared |
| `unavailable` | applicable and enabled, but data or executable missing | a rule note (for example an unreadable manifest); tools from Stage 5 |
| `error` | execution or parsing failed | Stage 5 adapters (unit-level synthetic until then) |

A non-empty `reason` is mandatory for `skipped`, `not_applicable`, `unavailable` and `error`, and both reporters print it. `not_applicable` is not a warning. `skipped`, `unavailable` and `error` count as warnings for the overall result unless a required check is involved.

## Overall result and exit codes

| Overall status | Exit | Meaning |
| --- | ---: | --- |
| `passed` | 0 | all selected checks passed or were not applicable |
| `passed_with_warnings` | 0 | non-blocking findings and/or skipped, unavailable or errored checks |
| `blocked` | 1 | at least one finding at or above `--fail-on` |
| `incomplete` | 2 | a required check did not run |
| `error` | 2 | configuration, IO or internal failure |

Warnings never exit 1 by themselves; `--fail-on medium` can make medium findings blocking. An interrupted run exits 130.

## Examples

Not applicable is not a warning, so a single-package repository still passes:

```text
$ node bin/rvt.js check --root fixtures/basic-ts
RVT 0.1.0-beta.0  profile=quick  fail-on=high  project=basic-ts (npm)
Stack: JavaScript, TypeScript

Checks: 3 passed, 1 not applicable
Findings: none

NOT APPLICABLE  builtin:RVT-WS-001  no workspace declaration detected

Result: PASSED  exit 0
```

Excluded rules stay visible with their reason:

```text
$ node bin/rvt.js check --root fixtures/basic-ts --rule RVT-PKG-001
RVT 0.1.0-beta.0  profile=quick  fail-on=high  project=basic-ts (npm)
Stack: JavaScript, TypeScript

Checks: 1 passed, 3 skipped
Findings: none

SKIPPED  builtin:RVT-PKG-002  not selected by --rule
SKIPPED  builtin:RVT-PKG-003  not selected by --rule
SKIPPED  builtin:RVT-WS-001  not selected by --rule

Result: PASSED WITH WARNINGS  exit 0
```

A medium finding only blocks when the threshold allows it:

```text
$ node bin/rvt.js check --root fixtures/pkg-invalid --fail-on medium; echo "exit=$?"
...
Result: BLOCKED (2 blocking findings)  exit 1
exit=1
```

With `--format json`, stdout is exactly one `ResultEnvelope` document (see `schema/rvt-result.schema.json`); every check carries its `status` and, when required, its `reason`.
