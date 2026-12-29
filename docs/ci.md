# RVT as a CI gate

RVT runs in CI as an *authoritative PR gate*: the policy (the `rvt.config.json`
that decides which rules run and with what severity) comes from the trusted base
branch, never from the pull request. The candidate tree is only inspected — under
`--safe-mode` every check that executes project code is skipped with a reason,
and nothing is installed or run from the candidate.

## The two-checkout model

The GitHub example in [`docs/ci/github-actions.yml`](./ci/github-actions.yml) puts
the model into practice:

1. **Check out the trusted policy** from `github.event.pull_request.base.sha`
   into a separate directory (e.g. `trusted/`).
2. **Check out the candidate** from `github.event.pull_request.head.sha` into a
   workspace directory (e.g. `workspace/`). The candidate is never executed.
3. **Place the trusted policy inside the candidate root** — the loader only
   accepts a config inside the project root, so the trusted policy replaces any
   candidate-provided `.trusted/` directory:
   ```bash
   rm -rf workspace/.trusted
   mkdir -p workspace/.trusted
   cp trusted/rvt.config.json workspace/.trusted/rvt.config.json
   ```
4. **Run RVT in safe mode** against the candidate root:
   ```bash
   rvt check --root workspace --config .trusted/rvt.config.json \
     --profile ci --safe-mode --format sarif --output rvt.sarif
   ```
5. **Upload SARIF** from a separate job that only runs after the gate, with
   `security-events: write` and nothing else.

## What the gate job may not do

- Never install or build anything from the candidate tree (no `pnpm install`,
  `npm ci`, `npm build`, ...). `rvt check` reads files; it never runs project
  code, and `--safe-mode` makes that a kill switch, not a convention.
- Never cache on candidate files. A cache key derived from the candidate would
  let a forked PR influence the trusted environment.
- Never use secrets. The gate job runs with `permissions: {}` (read-only
  `contents` only); the SARIF upload job gets `security-events: write` and
  nothing else.
- Never let the candidate disable a rule. `--config` pins the trusted policy,
  and the candidate's own `rvt.config.json` is not loaded (root confinement of
  `--config` stays in force).

## Branch protection

Add the gate job as a required status check on the default branch and protect
the branch with CODEOWNERS so a trusted maintainer reviews changes to
`rvt.config.json` and the workflow itself. A fork PR cannot write to the base
branch; `pull_request_target` keeps the workflow definition and the policy on
the base branch even for forks.

## SARIF trade-off

The gate job emits SARIF (`--format sarif`) and uploads it as an artifact; a
second job uploads it to code scanning (`security-events: write`). The upload
job is the only job that may write, and it runs only after the gate finishes.
If you do not need code scanning integration, skip the upload job and treat the
SARIF artifact as the gate's evidence.

## What RVT never does in the gate

- It never executes a workflow, an action, a `run` script or a setup step.
- It never interpolates or evaluates `${{ }}` expressions.
- It never opens `.env*` files or any file outside the config root and the
  discovered project files.
- Under `--safe-mode` it never runs a tool adapter, a custom check or a custom
  tool — built-in rules (`inspect` origin) keep running, everything else is
  reported `skipped` with the reason `skipped by --safe-mode`.

## Related

- [`docs/policy-trust.md`](./policy-trust.md) — the trust model, fork PR guidance
  and why `pull_request_target` is safe only in this shape.
- [`docs/ci/github-actions.yml`](./ci/github-actions.yml) — the example workflow.
- `docs/tools/trivy.md`, `docs/tools/actionlint.md`, `docs/tools/knip.md` — the
  adapters the gate may run under `--safe-mode` (they are skipped there too;
  their findings only appear in a full, trusted run).
