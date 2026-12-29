# GitHub Actions CI checks

RVT validates GitHub Actions workflows as *data*: the YAML is parsed, never executed, an action is never run and a `${{ }}` expression is never interpolated. Two cross-layer rules join the workflow with the project's manifests, and the optional [actionlint](./tools/actionlint.md) adapter adds the workflow linter's own findings.

## The two rules

| Rule | Joins | Fires when |
|---|---|---|
| [`RVT-CI-001`](./rules/RVT-CI-001.md) | `run` scripts, effective working directory, nearest `package.json` | a recognized package-manager call names a script the manifest does not define |
| [`RVT-CI-002`](./rules/RVT-CI-002.md) | `actions/setup-node` and matrix Node versions, `engines.node` | the requested Node range does not intersect a manifest's engine range |

Each rule documents its heuristic, evidence and limitations. The shared principles:

- **Evidence over guesses.** A finding names the workflow, the line, the value and the manifest it contradicts. A dynamic value (`${{ }}`), an alias (`lts/*`) or an unreadable file is a note, never a guessed finding.
- **Honest absence.** No workflow files means `not_applicable` with a reason, never a failure.
- **No execution, no network.** Workflows are text; RVT never runs a workflow, an action or a `run` script.
- **Bounded input.** A workflow above 1 MiB is skipped with a note, at most 200 workflow files are inspected, and malformed YAML becomes a note instead of a crash.

## Workflow parsing

The parser (`src/checks/ci/parse-workflows.ts`) discovers `.github/workflows/*.yml|yaml` through the stack's infrastructure discovery and the shared ignore policy, and parses each file with the `yaml` package's safe schema (D-109). The model keeps only what the rules need:

- per job: id, name, the effective `defaults.run.working-directory` (job over workflow), steps and Node version sources;
- per step: 1-based index, name, `run`, `uses`, `working-directory` and the line of its first key;
- per Node version source: raw value, kind (`node-version`, `node-version-file`, matrix), whether it is a `${{ }}` expression and its 1-based line.

Anchors and merge keys are expanded by the YAML parser. `.env*` files are never opened: only discovered workflow paths and the manifests the rules join with are read.

## Fixtures

| Fixture | Demonstrates |
|---|---|
| `fixtures/github-workflows` | the combined control tree: valid workflows, an invalid YAML file, a dynamic script and Node versions, a missing root script and a missing workspace script |
| `fixtures/tools/actionlint` | recorded JSONL, a malformed stream and the deterministic actionlint stand-in |

`tests/unit/checks/ci-*.test.ts`, `tests/unit/adapters/actionlint.test.ts` and `tests/e2e/check-ci.test.ts` cover the parser, both rules, the adapter and the CLI wiring.

## Statuses and exit codes

- `RVT-CI-001` defaults to severity `high`, which equals the default `--fail-on high`: a finding blocks the run (exit `1`).
- `RVT-CI-002` defaults to severity `medium`: a warning under the default threshold, blocking with `--fail-on medium`.
- A note (dynamic value, alias, unreadable manifest or version file, invalid YAML) makes the check `unavailable`, a warning that does not block.
- `not_applicable` (no workflows, or no `engines.node` for `RVT-CI-002`) does not change the overall result.

## What RVT never does

- It never executes a workflow, an action, a `run` script or a setup step.
- It never interpolates or evaluates `${{ }}` expressions.
- It never opens `.env*` files or any file outside the discovered workflows and the manifests it joins.
- It never echoes workflow or manifest text into evidence beyond the bounded identifiers and ranges a finding needs.

## Limits

- Only GitHub Actions is understood; other CI providers are out of scope.
- `cd` inside a `run` script is not followed; only declared working directories count.
- The package-manager forms and the Node version aliases are the documented ones per rule; anything else is ignored or noted.
- actionlint runs once at the root; per-job or per-workspace runs are not implemented.
