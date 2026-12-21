# Profiles and statuses

`rvt check` runs what a profile selects. `--profile <name>` picks it; the
default is `quick`, and the report records it as `run.profile`.

## Profiles

| Profile | Built-in rules | External tools | Custom checks |
| --- | --- | --- | --- |
| `quick` (default) | yes | no | none |
| `ci` | yes | yes | CI custom checks |
| `release` | yes | yes | CI and release custom checks |

A check excluded by the profile is reported as `skipped` with a reason such as
`not included in profile "quick"` - never dropped. Use `quick` as the fast loop
while editing, `ci` as the honest gate before claiming completion, and `release`
when release-only custom checks exist.

```bash
rvt check --profile quick --format json
rvt check --profile ci --format json
```

## Selecting checks

- `--rule <id>` (repeatable) restricts the run to the named checks. Ids are
  `RVT-...` built-in rules, `tool:<id>` tools and `custom:<id>` custom checks.
- Naming a `tool:<id>` narrows tools to those named; without any tool id, tools
  stay profile-driven.
- Everything else is reported as `skipped` with `not selected by --rule`.
- An explicit `--rule` overrides a config disablement for the named check,
  except `--no-custom`.
- An unknown id is a usage error: exit `2` with the known ids on stderr.

```bash
rvt check --rule RVT-PKG-001 --format json
```

## The six check statuses

Never collapse them:

| Status | Meaning | Verified? |
| --- | --- | --- |
| `passed` | executed, no policy-relevant problem | yes |
| `failed` | executed, at least one finding | yes, it failed |
| `not_applicable` | evidence says the check does not apply | no - say why |
| `skipped` | intentionally not run (profile, `--rule`, config) | no |
| `unavailable` | applicable and enabled, but data or executable missing | no |
| `error` | execution or parsing failed | no |

`skipped`, `unavailable` and `error` count as warnings; `not_applicable` is not
a warning but is not a pass either. Every status except `passed` and `failed`
carries a mandatory `reason`.

## Overall status and exit codes

| Overall | Exit | Meaning |
| --- | ---: | --- |
| `passed` | 0 | every selected check passed or was not applicable |
| `passed_with_warnings` | 0 | non-blocking findings and/or skipped, unavailable or errored checks |
| `blocked` | 1 | at least one finding at or above `--fail-on` |
| `incomplete` | 2 | a required check did not run |
| `error` | 2 | configuration, IO or internal failure |

An interrupted run exits `130`. `--fail-on` (default `high`) only decides
whether a finding blocks; it never turns a check that did not run into a pass.
`check` exits `0` or `1` depending on findings and tool availability: read the
statuses, not just the exit code.

## Precedence

CLI flag > `rvt.config.json` > built-in default for `--profile`, `--fail-on` and
`--rule`; `ignore.paths` is unioned with `--ignore`; `--config`/`--no-config`
choose the config file.
