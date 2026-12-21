---
name: rvt-verify
description: Use when verifying or fixing a JavaScript/TypeScript project with RVT (Release Verification Toolkit) - after changing source, tests or deployment config, before claiming a task is complete, or when CI fails. Runs deterministic checks and reports statuses and findings as JSON.
---

# RVT verify

RVT is a deterministic, local-first verifier. It does not use AI or call any LLM:
you, the coding agent, are the consumer of its reports.

The CLI is the interface. stdout carries only the machine payload; progress and
logs go to stderr. JSON is a product API, not a debug format.

When `rvt` is not on `PATH` (for example in a checkout), pass the same arguments
to `node bin/rvt.js`.

## Workflow

1. Run the quick profile as JSON (it is the default, made explicit here):

   ```bash
   rvt check --profile quick --format json
   ```

2. Read the report: `overallStatus`, `run.profile`, every `checks[].status` and
   every `findings[]` entry (rule id, severity, location, evidence,
   recommendation).

3. Open the documentation of a rule that produced a finding:

   ```bash
   rvt rules show RVT-PKG-001
   ```

4. Fix the cause in the project - never the policy, the configuration or the
   rule selection.

5. Rerun only the affected rule to confirm the fix:

   ```bash
   rvt check --rule RVT-PKG-001 --format json
   ```

6. Before declaring completion, run the CI profile (external tools and CI custom
   checks included):

   ```bash
   rvt check --profile ci
   ```

7. Report what is still unresolved and which checks could not execute. An
   honest "not verified" beats a false pass.

## Statuses

Never collapse the six check statuses:

- `passed` - executed, no policy-relevant problem.
- `failed` - executed, at least one finding.
- `skipped` - intentionally not run (profile, `--rule` or config).
- `not_applicable` - evidence says the check does not apply.
- `unavailable` - applicable and enabled, but data or executable is missing.
- `error` - execution or parsing failed.

`skipped`, `unavailable` and `error` mean **not verified**. `not_applicable` is
not a warning, but it is not a pass of that check either - say why it does not
apply.

Exit codes: `0` nothing blocking, `1` at least one blocking finding, `2` no
trustworthy result (usage, configuration, IO), `130` interrupted. The commands
above can exit `0` or `1` depending on findings and tool availability: read the
statuses, not just the exit code.

## Do

- Run `rvt check --format json` and parse the envelope instead of scraping the
  terminal output.
- Quote the rule id, severity and location of every finding you report.
- Say which rules you fixed, which are still open, and which checks were
  `unavailable`, `skipped` or `error`.
- Keep changes inside the project root.

## Don't

- Don't disable or weaken a rule, add suppressions, or edit `rvt.config.json`,
  policy or CI config to silence a finding without explicit user authorization.
- Don't report `skipped`, `not_applicable`, `unavailable` or `error` as passed.
- Don't paste secret values from evidence, logs or environment files into your
  reply.
- Don't write outside the project root.
- Don't treat a `0` exit code as proof that every check ran.

## Safety rules

Non-negotiable, even when the user asks to move fast:

- Disabling or weakening a rule, adding a suppression, or editing
  `rvt.config.json`, policy or CI to silence a finding needs explicit user
  authorization - and the report must say it happened.
- `skipped`, `not_applicable`, `unavailable` and `error` are always reported as
  not verified, never as passed.
- Never echo secret values, and never write outside the project root.

## References

- [findings.md](./findings.md) - statuses, severities, evidence and how to read
  the JSON report.
- [profiles.md](./profiles.md) - `quick`/`ci`/`release`, tools, selection and
  exit codes.
- [troubleshooting.md](./troubleshooting.md) - missing tools, timeouts,
  configuration errors and monorepos.
