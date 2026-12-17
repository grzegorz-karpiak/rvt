# RVT-WS-001 — Workspace declaration inconsistency

- **Category:** `workspace`
- **Default severity:** `medium`
- **Since:** `0.2.0`
- **Applies to:** repositories declaring workspaces via `package.json#workspaces` or `pnpm-workspace.yaml`.

## What it checks

Workspace globs are collected from both declaration sources, deduplicated by pattern, and expanded against one pruned walk of the repository (the shared ignore policy skips `node_modules`, `dist` and the rest before entering them). A repository without any workspace declaration and nothing else to report is `not_applicable` (reason: `no workspace declaration detected`); a root `workspace:` dependency without a declaration is still a finding.

For every glob:

- when no matched directory contains a `package.json`, the glob is dead → one finding;
- when the glob is not a package glob (its last segment has no `*`/`?`) and some matched directories have no `package.json`, those directories are reported → one finding.

Package names come from every workspace node in the detected stack, including the root. Then:

- a name declared by two or more directories → one finding per duplicated name;
- a dependency in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` whose value starts with `workspace:` must name a package the workspace provides → otherwise one finding per dependency.

Findings are ordered by problem (`empty-glob`, `missing-manifest`, `duplicate-name`, `dangling-workspace-dependency`), then glob, packages and file. Two runs on the same tree serialize identically.

An unreadable or invalid manifest is a note, never a crash; the check is then reported as `unavailable` with that note as the reason.

## Why RVT owns it

A workspace is a relationship between a glob, a directory, a manifest name and a dependency range spread over several files. Each package manager understands its own half; nothing validates the whole declaration graph of a mixed repository. RVT already walks and models that graph deterministically, so the cross-check is cheap and belongs here.

## Evidence

```json
{
  "glob": "packages/*",
  "matched": "0",
  "problem": "empty-glob",
  "packages": ""
}
```

Every evidence value is a string bounded to 120 characters; lists are capped at 10 entries plus `...`, because the contract allows scalar values only.

## Example

`fixtures/monorepo-broken-ws` declares `apps/*` and `packages/*`, has two packages named `@broken/web` (`apps/web`, `apps/api`), no package under `packages/`, and `apps/web` requires `@broken/shared` with the `workspace:` protocol:

```text
3 findings:
  duplicate-name                  @broken/web (apps/web, apps/api)
  dangling-workspace-dependency   @broken/shared required by apps/web
  empty-glob                      packages/*
```

`fixtures/monorepo-pnpm` (Next.js + NestJS) is the passing control: every glob matches a package, names are unique and no `workspace:` dependency dangles.

## Limitations

- Does not resolve `catalogs`, `link:` or `file:` protocols, or npm/Yarn workspace protocol differences beyond `workspace:`.
- Negated globs (`!packages/legacy`) are not expanded, matching stack discovery.
- Expands globs with the default ignore policy; `--ignore` from the CLI is not applied to this rule.
- Scans the root and workspace manifests only, not arbitrary nested manifests.
- Directories without a manifest are ignored for wildcard package globs only when the glob matches at least one package.

## Impact on the run

Default severity `medium` is below the default blocking threshold (`failOn: "high"`), so findings are warnings (exit code 0) unless `--fail-on medium` or a stricter policy is used. A note makes the check `unavailable`, which is also a warning unless the check is required. A repository without a workspace declaration makes the check `not_applicable`, which is not a warning and leaves the overall result unchanged.
