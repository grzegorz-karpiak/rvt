# Policy trust model

RVT can run as an authoritative PR gate under a *trusted base-branch policy*.
The policy decides which checks run and with what severity; it comes from the
base branch, never from the pull request. The candidate tree is only inspected.

## Trust classification

Every check origin is classified once, in `src/core/registry/trust.ts`:

| Class | Origin | Executes project code? | Runs under `--safe-mode`? |
|---|---|---|---|
| `inspect` | built-in rule | No | Yes |
| `execute` | tool adapter | Yes | No |
| `execute` | custom check | Yes | No |
| `execute` | custom tool | Yes | No |

`trustClassOf(origin)` maps the four origins (`rule`, `tool`, `custom-check`,
`custom-tool`) to a class; `runsInSafeMode(origin)` returns `true` only for
`inspect`. The classification is covered by an exhaustive registry test
(`tests/unit/trust-classification.test.ts`).

## `--safe-mode` is a kill switch

`--safe-mode` on `rvt check` is evaluated **before** profile resolution,
`--rule` activation and tool activation, so `--rule tool:knip` cannot re-enable
an executing check:

- built-in rules (`inspect`) keep running normally;
- every executing check — built-in tool adapters (Knip, Trivy, actionlint,
  zizmor), custom checks including `packageScript`, and custom tools — is
  reported `skipped` with the reason `skipped by --safe-mode`;
- no marker file, no output file, no side effect from the candidate tree is
  created by a skipped check.

A disabled rule is reported `skipped` with a reason, never `passed`. Safe mode
does not change the result envelope: skipped checks already carry a reason, and
exit codes remain `0`/`1`/`2`.

## Two-ref policy precedence

The trust fixtures model CI by placing the trusted base policy inside the
candidate workspace (`.trusted/rvt.config.json`) at test time:

- `fixtures/trust/base/rvt.config.json` — the trusted policy (from the base
  branch).
- `fixtures/trust/candidate/` — the untrusted project; its own config disables a
  rule and adds checks that write marker files.

`--config` pointing at the trusted policy keeps the required rule running even
though the candidate config disables it — the candidate config cannot disable a
rule when `--config` pins the base policy. `--config` root confinement stays in
force: the config must live inside the project root.

The integration proof (`tests/integration/safe-mode.test.ts`) shows no marker is
created in safe mode, while a control run without safe mode does create them —
the fixture is real, not vacuous. The e2e policy precedence test
(`tests/e2e/trust-policy.test.ts`) checks exit codes 0/1/2 stay unchanged.

## Fork PR guidance

Use `pull_request_target` so the workflow definition and the trusted policy are
read from the base branch, even for fork PRs:

- the gate job checks out `github.event.pull_request.base.sha` for the policy
  and `github.event.pull_request.head.sha` for the candidate;
- the candidate is never executed: nothing is installed, built, cached or run
  from it;
- the gate job is read-only (`permissions: {}` with `contents: read` at most);
- no secrets anywhere; the SARIF upload job is separate and holds only
  `security-events: write`.

## Why `pull_request_target` is safe only in this shape

`pull_request_target` runs in the context of the base branch, so a fork PR
cannot modify the workflow or inject secrets into it. It is safe **only** when:

1. the workflow file itself lives on the base branch and is never taken from the
   PR, and
2. no step installs, builds, caches or executes code from the candidate checkout,
   and
3. no secret is passed to any step that touches candidate files.

Do not:

- check out the candidate and run `pnpm install` / `npm ci` / a build script
  from it in the same job as the trusted policy — that executes untrusted code
  in a trusted context;
- derive a cache key from candidate files — a fork could poison the cache;
- pass `GITHUB_TOKEN` or any secret to a step that runs candidate code;
- let the candidate's `rvt.config.json` override the gate config — pin
  `--config` to the trusted policy instead.

If any of these holds, `pull_request_target` becomes a supply-chain risk; use a
`pull_request` workflow with the candidate config only, or run RVT locally from
a trusted checkout.

## Related

- [`docs/ci.md`](./ci.md) — running RVT as a CI gate; the example workflow and
  branch-protection notes.
- [`docs/ci/github-actions.yml`](./ci/github-actions.yml) — the example gate
  and SARIF upload jobs.
