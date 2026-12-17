# RVT-PKG-003 — Node version declaration does not satisfy engines.node

- **Category:** `package-metadata`
- **Default severity:** `medium`
- **Since:** `0.2.0`
- **Applies to:** the repository root and every workspace root, once per directory.

## What it checks

For each directory the rule reads two declarations, when present:

| Source | Field |
| --- | --- |
| `package.json` | `engines.node` (a semver range such as `>=24` or `^22.12.0`) |
| `.nvmrc`, else `.node-version` | the pinned Node version (`22`, `v22.1.0`, `lts/*`, …) |

Both values are parsed as semver ranges (`22` means `22.x`, `v22.1.0` is exact) and compared with `semver.intersects`, excluding prereleases. When the two ranges cannot overlap, the directory gets one finding naming the pin file, the declared version and the `engines.node` range.

Nothing is reported when:

- `package.json` has no `engines.node`, or there is no pin file: there is nothing to compare.
- The ranges intersect, for example `engines.node: ">=22"` with `.nvmrc` `22`.
- Either value is not a range `semver` can evaluate (`lts/*`, `node`, `stable`, a malformed range). The rule records a note instead and the check is reported as `unavailable` with that note as the reason. An unreadable or empty file is also a note, never a crash.

Findings are ordered by directory path; two runs on the same tree serialize identically.

## Why RVT owns it

The inconsistency is a relationship between two files in the same directory, and no single tool owns both: `nvm` reads only `.nvmrc`, the package manager reads only `engines.node`. RVT already knows the workspace graph, so the comparison is cheap, deterministic and offline.

## Evidence

```json
{
  "engines": ">=24",
  "declaredFile": ".nvmrc",
  "declaredVersion": "22",
  "satisfies": false
}
```

Every string is bounded to 120 characters. `satisfies` is always `false` on a finding; a satisfied pair produces no finding.

## Example

`fixtures/node-version-mismatch` pins `22` in `.nvmrc` while its manifest declares `"engines": { "node": ">=24" }`:

```text
.nvmrc declares Node 22, which does not satisfy engines.node ">=24".
```

This yields one medium finding. Fix it by pinning `.nvmrc` to a version inside the range, or by widening `engines.node` if the older Node is still supported.

## Limitations

- Does not read `.tool-versions`, Volta, or the Node version used by CI workflows; `RVT-CI-002` is the separate workflow rule.
- Compares only declarations in the same directory: a workspace does not inherit `engines.node` from the root.
- Uses `.nvmrc` when both `.nvmrc` and `.node-version` exist; the second file is ignored.
- Checks ranges, not the Node version actually running: `rvt` executes on whatever runtime invoked it.
- `engines.node` is advisory unless the package manager enforces it; the rule reports the contradiction, it does not enforce either side.

## Impact on the run

Default severity `medium` is below the default blocking threshold (`failOn: "high"`), so a mismatch is a warning and exit code 0. With `--fail-on medium` it blocks the run with exit code 1. A note makes the check `unavailable`, which is a warning unless a policy marks the check as required.
