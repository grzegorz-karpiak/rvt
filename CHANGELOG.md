# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0-beta.1] - 2026-12-29

### Fixed

- Actionlint adapter: accept real `actionlint -format '{{json .}}'` JSON array output (while keeping JSONL support), so workflow findings are reported instead of a parse error.
- CI smoke-tool installs: download Trivy/actionlint tarballs under the original asset filename so checksum verification (`sha256sum -c`) matches the checksums file entry.
- Smoke and trust fixtures: make the real-tool smoke tests deterministic in CI and move the trust-candidate marker script out of the gitignored `scripts/` path so the fixture is present in checkouts.
- Windows process test: tolerate PATH injection during process creation in the replace-env integration test.

### Changed

- Bump fixture manifest versions (`fastify`, `@nestjs/core`) to patched same-major releases and store the intentionally vulnerable Trivy smoke lockfile under a non-manifest filename.

## [0.1.0-beta.0] - 2026-12-29

### Public beta

This is the first public release of RVT, published as `@grzegorz-karpiak/rvt`
on npm (tag `next`). It is a **beta**: no semver or API stability promises are
made during the beta period. The `1.0.0` release will lock the result
contract, the CLI surface and the configuration schema. See
`docs/compatibility.md` for the compatibility policy.

### Added

- `rvt.config.json` schema v1 with strict validation, JSON-pointer errors,
  defaults and CLI precedence (`--config`, `--no-config`); `ignore.paths`,
  per-rule `enabled`/`severity`, profile and fail-on defaults.
- `rvt init` (stack detection, `--dry-run`, never overwrites) and `rvt sync`
  (plus `--dry-run`) with the committed `.rvt/stack.json` inventory, atomic
  writes and added/removed/changed diffs.
- Profiles `quick`, `ci` and `release` with `--profile` and repeatable `--rule`
  selection; a rule excluded by the profile or the selection is reported as
  `skipped` with a reason instead of disappearing.
- Six honest check statuses (`passed`, `failed`, `skipped`, `not_applicable`,
  `unavailable`, `error`), summary counts and the overall-status algorithm.
- `rvt rules list` and `rvt rules show <id>` with terminal and JSON output.
- `RVT-PKG-002` (conflicting package-manager lockfiles), `RVT-PKG-003` (Node
  version declaration does not satisfy `engines.node`) and `RVT-WS-001`
  (workspace declaration inconsistency), each with a rule document and fixtures.
- `RVT-ENV-001` (environment variable referenced in code but missing from
  `.env.example`) and `RVT-ENV-002` (Compose environment key not documented),
  each with a rule document and fixtures.
- `RVT-DOCKER-001` (container port declarations disagree), `RVT-DOCKER-002`
  (final stage runs an artifact it never provides), `RVT-DOCKER-003` (Compose
  references a missing build context, Dockerfile, service or `env_file`) and
  `RVT-DOCKER-004` (healthcheck binary missing from the final stage), each
  with a rule document and fixtures.
- `rvt stack` with terminal and JSON output, repeatable `--ignore`, `--output`
  and `--color`; the same richer `StackModel` is embedded in `rvt check` JSON.
- Workspace discovery for npm, pnpm, Yarn and Bun layouts, backed by a
  deterministic pruned walker and a shared ignore policy.
- Framework/application detection for Next.js, React, NestJS, Vue, Vite,
  Fastify and Express, with evidence and explicit ambiguity records.
- Dockerfile, Compose and GitHub Actions workflow discovery.
- A shell-free process executor for external tools: literal arguments,
  byte-capped stdout/stderr, per-run timeout with process-tree kill, abort
  handling and typed failure codes (`RVT_PROCESS_TIMEOUT`, `RVT_OUTPUT_LIMIT`,
  `RVT_PROCESS_SPAWN`, `RVT_PROCESS_INTERRUPTED`).
- Redaction of captured tool output (environment secrets, private keys, URL
  userinfo, authorization values, token shapes, secret assignments) before it
  becomes evidence or a reason.
- `tools.knip` configuration: activation `auto|required|disabled`, executable
  `path`, profiles and timeout.
- `rvt tools list` and `rvt tools check` with version detection, the supported
  range and exit `2` only for an unready `required` tool.
- Adapter contract and normalization helpers for external tools.
- The Knip adapter: runs Knip once at the root and maps its JSON report to
  findings with `knip:<issue type>` native ids and profile/activation-aware
  statuses.
- `rvt check` now runs selected external tools alongside the built-in rules and
  reports `skipped`, `unavailable` and `error` honestly; a `required` tool that
  cannot run makes the result `incomplete` (exit `2`).
- A real-Knip smoke test in CI and `docs/tools/knip.md`.
- `tools.trivy` configuration (activation, executable path, profiles and
  timeout), additive to config v1.
- The Trivy adapter for vulnerability and secret findings: native ids
  `trivy:<VulnerabilityID>` and `trivy:secret:<RuleID>`, severity mapping and
  secret values (`Match`, `Code`) dropped before they reach any output.
- Database metadata (version, last update) recorded from `trivy --version`
  when Trivy exposes it; a missing database or binary is `unavailable` with an
  update hint, never a pass.
- A real-Trivy smoke test in one pinned CI cell with a downloaded database,
  and `docs/tools/trivy.md`.
- `customChecks` configuration: user-declared checks that run a local command
  (no shell) or a package script with a timeout, bounded output, a confined
  working directory and `inherit`/`allowlist` environment modes; additive to
  config v1.
- Custom check output modes: `exit-code` (one finding on a non-zero exit) and
  `rvt-json` (strict `{ "findings": [...] }` payload, normalized with
  `custom:<id>:<ruleId>` ids and RVT-filled sources).
- `--no-custom` and `--rule custom:<id>` selection; `quick` never runs custom
  checks and an excluded check is reported as `skipped` with a reason.
- `customTools` configuration: user-declared external scanners that emit RVT
  JSON or SARIF 2.1.0, with the same bounded execution and environment model as
  custom checks; additive to config v1.
- SARIF 2.1.0 ingestion: strict parsing of the tool driver, rules and results,
  severity from `security-severity` or `level`, source metadata preserved and
  the raw payload never copied into evidence.
- `rvt check --format sarif`: a SARIF 2.1.0 export validated against the
  official schema, with rule metadata, level mapping, stable `rvt/v1`
  fingerprints and source properties; only findings with a real location are
  emitted and the JSON/terminal reports stay unchanged.
- `--no-custom` now also skips custom tools.
- The CI trust model: a trusted base-branch policy loaded with `--config` cannot be disabled by the candidate; `--safe-mode` skips every executing check (tool adapters, custom checks, custom tools) with the reason `skipped by --safe-mode`, and exit codes stay `0`/`1`/`2`; verified by two-ref trust fixtures and the acceptance demo.
- `docs/ci.md` and `docs/policy-trust.md`: the trust model, fork PR guidance, why `pull_request_target` is safe only in this shape, CODEOWNERS/branch protection and the SARIF upload trade-off; `docs/ci/github-actions.yml` is the example gate workflow (not auto-installed).

- `RVT-CI-001` (workflow runs a package script that does not exist) and
  `RVT-CI-002` (workflow Node version does not satisfy `engines.node`), with a
  safe workflow model, rule documents and fixtures.
- `tools.actionlint` configuration (activation, executable path, profiles and
  timeout), additive to config v1.
- The actionlint adapter: one run at the root with deterministic flags, JSONL
  parsing into `actionlint:<kind>` findings with 1-based positions, and
  shellcheck/pyflakes disabled by default.
- A real-actionlint smoke test in one pinned CI cell, and
  `docs/tools/actionlint.md`.
- `tools.zizmor` configuration (activation, executable path, profiles, timeout
  and the `online` opt-in, offline by default) and the zizmor adapter: one run
  at the root with `--format=json-v1 --offline`, strict JSON v1 parsing into
  `zizmor:<audit>` findings with 0-based rows normalized to 1-based positions,
  and honest exit-code/status mapping.
- A fake-zizmor e2e suite (findings, empty, malformed, no inputs, crash,
  timeout, offline assertion, online opt-in, disabled and required-missing)
  plus a real-zizmor smoke test in one pinned CI cell, and
  `docs/tools/zizmor.md`.
- The `rvt-verify` agent Skill (`skills/rvt-verify/`): the documented agent loop
  (quick JSON check, statuses and findings, `rvt rules show`, fix, `--rule`
  rerun, CI gate, honest report), the six statuses and non-negotiable safety
  rules, with `findings.md`, `profiles.md` and `troubleshooting.md` references.
- `docs/agent-workflow.md` with host installation notes and the
  `docs/snippets/AGENTS.rvt.md` snippet template, which is never written
  automatically (RVT creates or modifies no `AGENTS.md`).
- `tests/skill/run-skill-commands.mjs`: extracts every `rvt` command from the
  Skill, runs it on a temp copy of a fixture, asserts per-command exit-code sets,
  parses `--format json` output and checks the relative links.


