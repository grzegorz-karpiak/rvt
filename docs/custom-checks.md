# Custom checks

Custom checks let a project run its own verification commands through `rvt check`
without changing RVT source. They are configured in `rvt.config.json` under
`customChecks` and appear in the report as `custom:<id>` next to built-in rules
and tool checks.

> **Trusted code.** A custom check runs a command you wrote or a package script
> you installed. RVT bounds its output, timeout and working directory and
> redacts known secrets, but it does not sandbox it. Only configure commands you
> would run yourself.

## Configuration

```json
{
  "version": 1,
  "customChecks": [
    {
      "id": "lint",
      "command": { "command": "node", "args": ["scripts/lint.mjs"] },
      "output": "rvt-json",
      "timeoutMs": 120000
    },
    {
      "id": "migrations",
      "packageScript": "db:check",
      "profiles": ["release"],
      "severity": "critical"
    }
  ]
}
```

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | `string` (`^[a-z0-9][a-z0-9-]*$`) | required | Stable name; the check id is `custom:<id>`. |
| `enabled` | `boolean` | `true` | `false` reports the check as `skipped`. |
| `profiles` | profile array | `["ci", "release"]` | Profiles that include the check; `quick` never runs custom checks. |
| `command` | `{ command, args? }` | one of the two | Executable and literal arguments; no shell. |
| `packageScript` | `string` | one of the two | Script name passed to the detected package manager (`run <script>`), which uses a shell. |
| `cwd` | `string` | `.` | Working directory relative to the project root and confined to it. |
| `env.mode` | `"inherit" \| "allowlist"` | `inherit` | `inherit` forwards the environment; `allowlist` forwards a minimal platform set plus `env.allow`. |
| `env.allow` | `string[]` | `[]` | Names forwarded in `allowlist` mode. |
| `env.set` | `{ [name]: string }` | `{}` | Values merged last; never echoed into the report. |
| `timeoutMs` | integer (`1`–`3600000`) | `120000` | Timeout of one run; the process tree is killed. |
| `output` | `"rvt-json" \| "exit-code"` | `exit-code` | How the result is read. |
| `severity` | severity ladder | `high` | Severity of the failure finding in `exit-code` mode. |

Exactly one of `command` and `packageScript` is required, ids must be unique,
and `cwd` must stay inside the project root; violating any of these is a config
error (exit `2`).

## Output modes

### `exit-code`

Exit `0` is `passed`. Any other exit code is `failed` with one finding that
records the exit code (and a redacted stderr excerpt when there is one) at the
configured severity.

### `rvt-json`

The command must print one JSON document to stdout:

```json
{
  "findings": [
    {
      "ruleId": "no-debug",
      "severity": "medium",
      "title": "Debug statement",
      "message": "Remove the debugger statement.",
      "location": { "file": "src/index.ts", "line": 3 },
      "evidence": { "statement": "debugger" }
    }
  ]
}
```

`ruleId`, `severity`, `title` and `message` are required; `category` (default
`custom`), `location`, `evidence`, `recommendation` and `documentationUrl` are
optional. Unknown keys are rejected. RVT fills `source` from the check and
prefixes the reported rule id: `custom:<id>:<ruleId>`. Text is bounded and
redacted before it reaches the report.

An invalid payload is an `error` with a parse reason, never an empty pass. A
valid empty payload with exit `0` is `passed`; with a non-zero exit it is
`failed`.

## Selection and statuses

- `quick` never runs custom checks; `ci` and `release` run the checks whose
  `profiles` include the effective profile.
- `--rule custom:<id>` selects only that check (other checks are `skipped`).
- `--no-custom` skips every custom check (and custom tool), even one named by
  `--rule`.
- `enabled: false` skips the check unless `--rule` names it.

| Situation | Status |
| --- | --- |
| Not in the profile, `--no-custom`, `enabled: false` | `skipped` with a reason |
| Exit-code `0`, valid empty payload and `0` | `passed` |
| Non-zero exit code, payload findings | `failed` |
| Spawn failure, timeout, output limit, invalid payload | `error` |

A timeout or output overflow kills the process tree and the run continues with
the next check. SIGINT interrupts the run and exits `130`.

## Limits

- Command mode never uses a shell; `packageScript` does, through the package
  manager.
- stdout is capped at 8 MiB and stderr at 1 MiB per check; an overflow is an
  `error`.
- Checks run sequentially in config order.
- Values from `env.set` and sensitive environment variables are redacted from
  reasons, findings and payload text.
