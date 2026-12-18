# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `rvt.config.json` schema v1 with strict validation, JSON-pointer errors,
  defaults and CLI precedence (`--config`, `--no-config`); `ignore.paths`,
  per-rule `enabled`/`severity`, profile and fail-on defaults.
- `rvt init` (stack detection, `--dry-run`, never overwrites) and `rvt sync`
  (plus `--dry-run`) with the committed `.rvt/stack.json` inventory, atomic
  writes and added/removed/changed diffs.
- `docs/config.md` documenting the schema, precedence, commands and inventory
  ownership.
- Profiles `quick`, `ci` and `release` with `--profile` and repeatable `--rule`
  selection; a rule excluded by the profile or the selection is reported as
  `skipped` with a reason instead of disappearing.
- Six honest check statuses (`passed`, `failed`, `skipped`, `not_applicable`,
  `unavailable`, `error`), summary counts and the overall-status algorithm,
  documented in `docs/profiles.md`.
- `rvt rules list` and `rvt rules show <id>` with terminal and JSON output.
- `RVT-PKG-002` (conflicting package-manager lockfiles), `RVT-PKG-003` (Node
  version declaration does not satisfy `engines.node`) and `RVT-WS-001`
  (workspace declaration inconsistency), each with a rule document and fixtures.
- `rvt stack` with terminal and JSON output, repeatable `--ignore`, `--output`
  and `--color`; the same richer `StackModel` is embedded in `rvt check` JSON.
- Workspace discovery for npm, pnpm, Yarn and Bun layouts, backed by a
  deterministic pruned walker and a shared ignore policy.
- Framework/application detection for Next.js, React, NestJS, Vue, Vite,
  Fastify and Express, with evidence and explicit ambiguity records.
- Dockerfile, Compose and GitHub Actions workflow discovery.
- `docs/stack-detection.md` documenting signals, the ignore policy, ambiguity
  rules and current limitations.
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
- A real-Knip smoke test in CI, `docs/tools/knip.md` and
  `docs/process-execution.md`.

## [0.1.0] - 2026-08-14

First usable check.

### Added

- `rvt check` with `--root`, `--format terminal|json`, `--output`, `--color`,
  `--fail-on` and exit codes 0/1/2/130.
- Minimal JavaScript/TypeScript stack detection with evidence.
- `RVT-PKG-001`, validating `package.json` manifest fields.
- Versioned result contract v1 with a generated JSON Schema, plus terminal and
  JSON reporters.
- Cross-platform GitHub Actions CI matrix and a short usage guide in `README.md`.
