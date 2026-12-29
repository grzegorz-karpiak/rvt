# Custom tools

Custom tools let a project plug any local scanner into `rvt check` without
changing RVT source. They are configured in `rvt.config.json` under
`customTools` and appear in the report as `tool:<id>` next to the built-in tools.

> **Trusted code.** A custom tool runs a command you configured. RVT bounds its
> output, timeout and working directory and redacts known secrets, but it does
> not sandbox it. Only configure commands you would run yourself.

## Difference from custom checks and built-in tools

- A **custom check** verifies the project itself and reports `custom:<id>`; it
  reads exit codes or an RVT JSON payload.
- A **custom tool** is an external scanner: it reads a scanner's stdout as RVT
  JSON or SARIF 2.1.0 and reports `tool:<id>`.
- A **built-in tool** (Knip, Trivy) is integrated in RVT with a fixed adapter and
  version range; custom tools are user-defined and get no version probing.

## Configuration

```json
{
  "version": 1,
  "customTools": [
    {
      "id": "my-scanner",
      "command": { "command": "node", "args": ["tools/scanner.mjs"] },
      "output": "sarif",
      "profiles": ["ci"]
    }
  ]
}
```

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` (`^[a-z0-9][a-z0-9-]*$`) | required | Stable name; the check id is `tool:<id>`. `knip` and `trivy` are reserved. |
| `enabled` | `boolean` | `true` | `false` reports the tool as `skipped`. |
| `profiles` | profile array | `["ci", "release"]` | Profiles that include the tool; `quick` never runs custom tools. |
| `command` | `{ command, args? }` | required | Executable and literal arguments; no shell. |
| `cwd` | `string` | `.` | Working directory relative to the project root and confined to it. |
| `env.mode` | `"inherit" \| "allowlist"` | `inherit` | Same environment model as custom checks. |
| `env.allow` | `string[]` | `[]` | Names forwarded in `allowlist` mode. |
| `env.set` | `{ [name]: string }` | `{}` | Values merged last; never echoed into the report. |
| `timeoutMs` | integer (`1`–`3600000`) | `120000` | Timeout of one run; the process tree is killed. |
| `output` | `"rvt-json" \| "sarif"` | required | What the scanner emits on stdout. |
| `severity` | severity ladder | `high` | Fallback severity for `rvt-json` findings that omit one. |

Ids must be unique and may not shadow the built-in tools; `cwd` must stay inside
the project root (exit `2` otherwise).

## Output formats

### `rvt-json`

The strict `{ "findings": [...] }` document described in
[custom checks](./custom-checks.md). RVT fills the source as
`{ type: "tool", id: "<tool id>" }` and reports `tool:<id>:<ruleId>`.

### `sarif`

A SARIF 2.1.0 log. RVT reads:

- `runs[].tool.driver.name` / `version` (the original scanner metadata),
- `runs[].tool.driver.rules[]` (`id`, `shortDescription`, `defaultConfiguration.level`),
- `runs[].results[]`: `ruleId` (or `ruleIndex`), `level`, `message.text`,
  `locations[].physicalLocation.artifactLocation.uri` and `region`,
  `properties["security-severity"]`.

Everything else in the document is ignored, and the raw payload never becomes
evidence. The first located result per finding wins; results without a location
stay findings without a location.

Severity: `security-severity` (CVSS-like) wins: `>= 9` critical, `>= 7` high,
`>= 4` medium, `> 0` low; otherwise `level`: `error` → high, `warning` → medium,
`note` → low, `none`/missing → info.

Findings keep the scanner's own identity:
`source: { type: "tool", id: "<driver name>", nativeRuleId: "<ruleId>" }`.

## Statuses

| Situation | Status |
| --- | --- |
| Not in the profile, `--no-custom`, `enabled: false` | `skipped` with a reason |
| Findings parsed from the payload | `failed` |
| No findings and exit `0` | `passed` |
| Invalid/unsupported payload, spawn failure, timeout, output limit | `error` |
| No findings but a non-zero exit | `error` (the scanner did not answer) |

`--no-custom` skips custom checks and custom tools alike. Custom tools run
sequentially after the built-in tools and custom checks.

## Limits

- stdout is capped at 8 MiB and stderr at 1 MiB per tool; an overflow is an
  `error`.
- SARIF is untrusted input: text is bounded, redacted and validated; an
  unsupported version is an error, never an empty pass.
- No network access, no downloads: the scanner executable must already exist.
- `rvt check --format sarif` exports RVT's own report; see
  [output formats](./output-formats.md).
