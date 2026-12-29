# Output formats

Every reporting command accepts `--format terminal|json|sarif`; not every
command can produce every format.

| Command | `terminal` | `json` | `sarif` |
| --- | --- | --- | --- |
| `rvt check` | yes | yes (result envelope) | yes (SARIF 2.1.0) |
| `rvt stack` | yes | yes (`StackModel`) | refused (exit `2`) |
| `rvt rules list/show` | yes | yes | refused (exit `2`) |
| `rvt tools list/check` | yes | yes | refused (exit `2`) |

`--output <file>` writes the same document atomically and keeps stdout empty;
`--color` never affects JSON or SARIF.

## RVT result envelope (`rvt check --format json`)

The versioned contract documented in `schema/rvt-result.schema.json`: run
metadata, the stack, every check execution (including skipped ones), the
findings and the summary counts. It is the complete report; the other formats
are projections of it.

## SARIF export (`rvt check --format sarif`)

One SARIF 2.1.0 log (`$schema`, `version: "2.1.0"`, one run):

- `runs[0].tool.driver`: `name: "rvt"`, `version` (the RVT version that produced
  it) and `rules[]` with `id`, `shortDescription.text` and a `category`
  property.
- `runs[0].results[]`: one result per finding **that has a real location**.
  Findings without a location (repository-level notes) stay in the JSON and
  terminal reports but cannot be represented as SARIF results, so the result
  count may be lower than the JSON finding count.
- Each result carries `ruleId`, `ruleIndex`, `level` (`critical`/`high` →
  `error`, `medium` → `warning`, `low`/`info` → `note`), `message.text`, the
  physical location (`artifactLocation.uri` as a POSIX path plus the region
  when a line is known), `partialFingerprints["rvt/v1"]` and `properties`:
  `sourceType`, `sourceId`, `nativeRuleId` (when present), `severity` and
  `category`.
- The fingerprint is a truncated SHA-256 of the rule id, source, location and
  message: stable across runs and platforms, with no timestamps or absolute
  paths.

The document validates against the official SARIF 2.1.0 schema
(`schema/sarif-2.1.0.schema.json`); the contract test uses `ajv` (dev-only) to
enforce it. Adding SARIF output leaves the JSON and terminal reports unchanged.

## Determinism

Reports are byte-identical for the same input: checks are sorted by registry
order then id, findings by severity, location and rule id, and SARIF rules by
first appearance. Timestamps appear only in the envelope's `run.startedAt`, never
in SARIF.
