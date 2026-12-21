# Troubleshooting

Start with the exit code (see [profiles.md](./profiles.md)) and stderr: stdout
stays machine-readable, diagnostics go to stderr.

## Configuration errors (exit 2)

The config is strictly validated; unknown keys, wrong types and unknown rule ids
are errors, never a silent fallback:

```text
rvt.config.json#/check/rules/RVT-XXX-999: unknown rule id
```

- Fix the reported JSON pointer in `rvt.config.json`; never weaken a rule to
  silence the error.
- `--no-config` runs with the documented defaults; `--config <path>` selects
  another file, and both together are a usage error.
- Paths in `ignore.paths`, `tools.<id>.path`, custom `cwd` and `--config` must
  stay inside the project root.

## A tool is missing or unsupported

- The `quick` profile never runs external tools; use `--profile ci` or
  `--profile release`.
- A missing binary is reported as `unavailable` with an install hint, never as
  a pass.
- Activation decides what happens next: `auto` is a warning, `required` makes
  the run `incomplete` (exit 2), `disabled` reports `skipped`.
- A version outside the supported range is `unavailable`: update the tool.
- `tools.<id>.path` must point inside the project root.

```bash
rvt tools list
```

`rvt tools check` exits `2` when a required tool is not ready.

## Trivy has no database

Without a vulnerability database the check is `unavailable` with the download
hint; RVT never downloads it. Run this yourself, once:

```text
trivy fs --download-db-only
```

## zizmor needs the network

Offline is the default (`--offline`). Set `tools.zizmor.online: true` only when a
remote audit is really needed; a token is inherited from the environment, never
read from the config.

## Timeouts and output limits

A timeout or an output cap becomes `error` with a typed reason
(`RVT_PROCESS_TIMEOUT`, `RVT_OUTPUT_LIMIT`), and the process tree is killed.
Raise the bounded `tools.<id>.timeoutMs` or `customChecks[].timeoutMs`, or
narrow the run with `--rule`.

## Monorepos and workspaces

- Run at the repository root: RVT detects workspaces and applications and
  scopes the report per workspace.
- Several lockfiles in one directory are reported by `RVT-PKG-002`;
  inconsistent workspace globs by `RVT-WS-001`.
- To inspect one package, point `--root` at it; exclude generated trees with
  `ignore.paths` or `--ignore`.

```bash
rvt stack --format json
```

## A check does not run

- `skipped` with `disabled by config`: the rule is off in `rvt.config.json`.
- `skipped` with `not included in profile`: use `ci` or `release`.
- `skipped` with `not selected by --rule`: another `--rule` narrowed the run.
- `not_applicable`: the check does not apply to this project shape.

None of these is a pass: report them as not verified.

## Interrupted

Exit `130` means the run was interrupted; rerun it.
