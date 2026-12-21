# RVT-CI-002 — Workflow Node version does not satisfy engines.node

- **Category:** `ci`
- **Default severity:** `medium`
- **Since:** `0.5.0`
- **Applies to:** projects with GitHub Actions workflows (`.github/workflows/*.yml|yaml`).

## What it checks

Every discovered workflow is parsed as data and the Node versions it requests are collected:

| Source | Values |
| --- | --- |
| `actions/setup-node` step | `with.node-version`, `with.node-version-file` |
| `strategy.matrix` | `node-version` entries, including `matrix.include` entries |

Each static value is parsed as a semver range (`22` means `22.x`, `>=20`, `24.x` and `22.12.0` are all ranges). The range is intersected with `engines.node` from the root `package.json` and, when the job's working directory resolves to a workspace manifest that declares its own `engines.node`, with that range too. An empty intersection produces one finding at the value's line, naming the manifest whose contract is violated.

Nothing is reported when:

- There are no workflow files: the check is `not_applicable` (reason: `no GitHub Actions workflows`).
- No `engines.node` is declared in the root or in any job workspace: the check is `not_applicable` (reason: `no engines.node declared`).
- The ranges intersect, for example `engines.node: ">=24"` with `node-version: 26` or a matrix of `24` and `26`.
- The value cannot be evaluated statically: `lts/*`, `node`, `stable`, a `${{ }}` expression, an empty value, a non-semver `node-version-file` content, a missing or unreadable version file and an `engines.node` that is not a semver range are recorded as notes, never as findings. An invalid workflow YAML is also a note for that file.

A `node-version-file` path is resolved from the repository root, like `actions/setup-node` does; a path that escapes the root is refused and noted. A working directory that escapes the root is refused the same way.

## Why RVT owns it

The Node version a workflow installs and the version range a manifest promises are two files written by different people. `actionlint` checks the workflow syntax, and the setup action happily installs any version; nothing compares the two. A mismatch means CI tests a runtime the project does not claim to support (or fails after the push). RVT already parses both files offline, so the comparison is cheap and deterministic.

## Evidence

```json
{
  "workflow": ".github/workflows/node-version.yml",
  "nodeVersion": "22",
  "kind": "node-version",
  "engines": ">=24",
  "packageJson": "package.json"
}
```

Evidence is identifiers and ranges only: no file contents.

## Example

`fixtures/github-workflows` declares `"engines": { "node": ">=24" }` at the root:

```yaml
# .github/workflows/node-version.yml
- uses: actions/setup-node@v4
  with:
    node-version: 22      # finding: 22 does not satisfy >=24
```

```yaml
strategy:
  matrix:
    node-version: [24, 26]  # ok: both satisfy >=24
```

A matrix value is checked like any other version; a range such as `24.x` is intersected, not compared as a string.

## Limitations

- `node-version-file` paths are resolved from the repository root; a file resolved relative to a step working directory is not found.
- `lts/*`, `node`, `stable`, GitHub expressions and non-semver file contents are notes: RVT never guesses a version.
- A workspace does not inherit the root `engines`, so the root range is checked as the repository-wide contract in addition to the workspace range.
- Ranges are intersected, so a floating version such as `24.x` can satisfy both sides.
- Workflows are data: RVT never runs a workflow, an action or a setup step, and never interpolates `${{ }}`.

## Impact on the run

Default severity `medium` is below the default blocking threshold (`failOn: "high"`), so a mismatch is a warning and exit code 0. With `--fail-on medium` it blocks the run with exit code 1. Notes make the check `unavailable`, a warning unless a policy marks the check as required. A project without workflows or without `engines.node` is `not_applicable` and does not change the overall result.
