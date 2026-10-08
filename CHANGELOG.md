# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `rvt stack` with terminal and JSON output, repeatable `--ignore`, `--output`
  and `--color`; the same richer `StackModel` is embedded in `rvt check` JSON.
- Workspace discovery for npm, pnpm, Yarn and Bun layouts, backed by a
  deterministic pruned walker and a shared ignore policy.
- Framework/application detection for Next.js, React, NestJS, Vue, Vite,
  Fastify and Express, with evidence and explicit ambiguity records.
- Dockerfile, Compose and GitHub Actions workflow discovery.
- `docs/stack-detection.md` documenting signals, the ignore policy, ambiguity
  rules and current limitations.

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
