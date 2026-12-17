# RVT-PKG-002 — Conflicting package-manager lockfiles

- **Category:** `package-metadata`
- **Default severity:** `high`
- **Since:** `0.2.0`
- **Applies to:** the repository root and every workspace root, once per directory.

## What it checks

Each directory is matched against the lockfiles RVT knows:

| Lockfile | Package manager |
| --- | --- |
| `package-lock.json`, `npm-shrinkwrap.json` | npm |
| `pnpm-lock.yaml` | pnpm |
| `yarn.lock` | Yarn |
| `bun.lock`, `bun.lockb` | Bun |

When one directory contains lockfiles from more than one package manager, the rule emits exactly one finding for that directory listing every present lockfile and manager. Two lockfiles of the same manager (`package-lock.json` + `npm-shrinkwrap.json`, `bun.lock` + `bun.lockb`) are not a conflict.

Different managers in different directories are not a finding: a polyglot monorepo can be intentional. The rule records a note instead, and the check is reported as `unavailable` with that note as the reason. An unreadable directory is also a note, never a crash.

Findings are ordered by directory path; within a finding lockfiles are sorted by name and managers follow the canonical order npm, pnpm, Yarn, Bun.

## Why RVT owns it

The conflict is a relationship between files and the workspace layout, not a property of one lockfile. Package managers only reason about their own lockfile, so nothing warns when npm and pnpm lockfiles coexist in the same directory; RVT sees the whole repository graph and can. The check is cheap and deterministic, so it is not delegated.

## Evidence

```json
{
  "directory": ".",
  "lockfiles": "package-lock.json, pnpm-lock.yaml",
  "packageManagers": "npm, pnpm"
}
```

Every evidence value is a string bounded to 120 characters; the contract allows scalar values only, so the lists are joined with `", "`.

## Example

`fixtures/ambiguous-lockfiles` contains `package-lock.json` and `pnpm-lock.yaml` at the root:

```text
package-lock.json
pnpm-lock.yaml
```

This yields one high finding. Fix it by deleting the stale lockfile and keeping the package manager the project actually uses.

A monorepo with `pnpm-lock.yaml` at the root and `apps/web/package-lock.json` yields no finding and one note. Keep that layout only when the mixed managers are intentional.

## Limitations

- Does not inspect lockfile contents, versions or freshness.
- Does not compare lockfiles with the `packageManager` field in `package.json`.
- Scans the root and workspace roots only; nested directories that are not workspaces are out of scope.
- Multiple lockfiles of the same manager are accepted, not reported.
- A repository without any lockfile passes; the rule does not require one.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`), so a lockfile conflict blocks the run with exit code 1. The cross-directory note makes the check `unavailable`, which is a warning (exit code 0) unless a policy marks the check as required.
