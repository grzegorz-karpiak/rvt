# Findings

How to read an RVT report and act on a finding.

## Get the report

```bash
rvt check --profile quick --format json
```

stdout carries exactly one result envelope and nothing else; progress and logs
go to stderr. `--output report.json` writes the same document to a file and
keeps stdout empty. The terminal format is a projection of the same data: parse
the JSON instead of scraping it.

Rule metadata and the rule's own documentation:

```bash
rvt rules show RVT-PKG-001 --format json
```

## The envelope

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Contract version (`1.0`). |
| `rvtVersion` | The RVT version that produced the report. |
| `run` | `profile`, `failOn`, `root`, `startedAt`, `durationMs`, `config { path, source, hash }`, `exitCode` and the overall `status`. |
| `stack` | Detected languages, package managers, workspaces, applications and infrastructure. |
| `checks` | One entry per selected check, including skipped ones. |
| `findings` | Every finding from `checks`, flattened and sorted. |
| `summary` | Counts: `checks.byStatus`, `findings.bySeverity` and `findings.blocking`. |

## One check

| Field | Meaning |
| --- | --- |
| `checkId` | `builtin:RVT-PKG-001`, `tool:knip` or `custom:<id>`. |
| `kind` | `builtin`, `tool` or `custom`. |
| `status` | One of the six statuses (see [profiles.md](./profiles.md)). |
| `scope` | `repository`, `workspace`, `application`, `service` or `file`, with id/path when known. |
| `reason` | Why the check did not pass; mandatory for every status except `passed` and `failed`. |
| `findings` | The check's findings. |
| `durationMs`, `tool` | Timing; tool metadata (`name`, `version`, database info for Trivy). |

## One finding

| Field | Meaning |
| --- | --- |
| `ruleId` | Stable id: `RVT-<AREA>-<NNN>` or a native tool id (`knip:<type>`, `trivy:<id>`, `actionlint:<rule>`, `zizmor:<audit>`). |
| `source` | `type` (`builtin`/`tool`/`custom`), `id`, optional `version` and `nativeRuleId`. |
| `severity` | `info` < `low` < `medium` < `high` < `critical`. |
| `category`, `title`, `message` | What was found, in one place. |
| `location` | `file` and optional 1-based `line`, `column`, `endLine`, `endColumn`. |
| `evidence` | Bounded, redacted key/value facts - never raw dumps or secret values. |
| `recommendation`, `documentationUrl` | How to fix it and where to read more. |

`--fail-on <severity>` (default `high`) sets the lowest severity that blocks a
run; `summary.findings.blocking` counts exactly those findings.

## Triage order

1. Read `run.status` and `run.exitCode` first (the mapping is in
   [profiles.md](./profiles.md)).
2. Handle blocking findings before warnings.
3. For each finding, open `rvt rules show <ruleId>` and fix the cause in the
   project.
4. Rerun only the affected rule: `rvt check --rule <ruleId> --format json`.
5. Read the remaining statuses: `skipped`, `unavailable` and `error` mean not
   verified; `not_applicable` is not a pass of that check either.
6. Before claiming completion, run the CI profile.

## Do not

- Do not edit `rvt.config.json`, add suppressions or disable a rule to make a
  finding disappear without explicit user authorization.
- Do not paste `evidence` that may contain secrets into a reply or a ticket;
  redact it.
- Do not summarize a `skipped` or `unavailable` check as passed.
