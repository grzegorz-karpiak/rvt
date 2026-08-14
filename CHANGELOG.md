# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
