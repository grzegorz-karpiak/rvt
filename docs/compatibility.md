# Compatibility policy

RVT is in public beta (`0.x`). This document describes the stability guarantees
you can expect, and when they begin.

## During the beta (`0.x` releases)

**No semver or API stability promises are made.** The following may change in
any `0.x` release without a major version bump:

- The result contract (envelope shape, rule IDs, statuses, exit codes).
- The CLI surface (`rvt check`, `rvt stack`, `rvt rules`, `rvt tools`,
  flags, defaults).
- The configuration schema (`rvt.config.json` v1).
- Behavior of rules, adapters and reporters.

Breaking changes are announced in `CHANGELOG.md`. Adopters on `0.x` should
pin an exact version (e.g. `@grzegorz-karpiak/rvt@0.1.0-beta.0`) and review the
changelog before upgrading.

## Starting with `1.0.0`

The `1.0.0` release locks the contract:

- Result envelope v1, immutable rule IDs, six check statuses, exit codes
  `0`/`1`/`2`/`130`.
- CLI commands and flags as documented in `README.md`.
- `rvt.config.json` schema v1.

After `1.0.0`, semver applies strictly: breaking changes require a major
bump, new features a minor, bug fixes a patch.

## Versioning

RVT follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
from `1.0.0`. Beta releases use `0.x` versioning and are published to npm
under the `next` tag until `1.0.0` is promoted to `latest`.

## Support window

Only the latest `0.x` release is supported during the beta. Older beta
versions receive no patches or security updates.
