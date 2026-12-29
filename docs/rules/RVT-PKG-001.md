# RVT-PKG-001 — Invalid package manifest structure

- **Category:** `package-metadata`
- **Default severity:** `medium`
- **Since:** `0.1.0-beta.0`
- **Applies to:** every `package.json` in the repository graph (the root and, from Stage 2, workspace manifests), once per manifest.

## What it checks

`RVT-PKG-001` requires each `package.json` to be a JSON object with:

| Field | Expected | Finding when violated |
| --- | --- | --- |
| manifest | a JSON object | the file is unparseable or not an object |
| `name` | a non-empty string | missing, not a string or blank |
| `version` | a strict SemVer 2.0.0 string (`1.0.0`, `1.0.0-beta.1`, `1.0.0+build.5`) | missing or invalid, only when `private !== true` |
| `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies` | an object whose values are strings | present and not an object, or any non-string value |
| `workspaces` | an array of strings or `{ "packages": string[] }` | any other shape |

One finding is emitted per violated field. Findings are ordered deterministically: workspace path, then field in the order above. A missing or unreadable manifest produces no finding and no crash; the rule records a note on the outcome instead.

## Why RVT owns it

No specialist tool validates RVT's own manifest expectations, and every later rule (workspace resolution, dependency and lockfile checks) depends on a well-formed manifest. The check is cheap and deterministic, so it is not delegated.

## Evidence

```json
{
  "manifest": "package.json",
  "field": "devDependencies",
  "expected": "an object with string values",
  "actual": "typescript=5"
}
```

`actual` is a bounded rendering (120 characters max) of the offending value. The whole manifest is never dumped, and parser messages are never echoed because they can quote file content.

## Example

Invalid:

```json
{
  "name": "pkg-invalid",
  "version": "not-semver",
  "private": false,
  "devDependencies": {
    "typescript": 5
  }
}
```

This yields two findings: `version` (expected a valid semver string) and `devDependencies` (expected string values). Fixing it:

```json
{
  "name": "pkg-invalid",
  "version": "1.0.0",
  "private": false,
  "devDependencies": {
    "typescript": "^5.0.0"
  }
}
```

A private package may omit `version` or use any value, because private packages are never published.

## Limitations

- Does not verify that dependencies exist, that versions resolve in a registry, or that `scripts` are sensible.
- Stage 1 detects only the root workspace, so only the root `package.json` is inspected; workspace manifests arrive with Stage 2 workspace discovery.
- Accepts strict SemVer strings only; ranges such as `^1.0.0`, `v1.0.0` or two-part versions are rejected for `version`.
- `workspaces` entries are checked for shape only; whether the globs match directories is a Stage 2 concern.

## Impact on the run

Default severity `medium` is below the default blocking threshold (`failOn: "high"`), so on the default policy the check reports `passed_with_warnings` with exit code 0. Raise `failOn` or the rule severity to make it blocking.
