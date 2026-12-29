<!--
  RVT snippet for AGENTS.md - a template, never written automatically.
  RVT creates or modifies no AGENTS.md: paste the section below into yours.
  Keep it short; the full workflow lives in the rvt-verify skill.
-->

## Verification with RVT

- Before claiming a task complete run `rvt check --profile quick --format json`;
  before a PR run `rvt check --profile ci`.
- Parse the JSON envelope and read every `checks[].status`. `skipped`,
  `unavailable` and `error` mean not verified; `not_applicable` is not a pass.
- Fix the cause, never the policy: do not disable or weaken a rule, add
  suppressions, or edit `rvt.config.json` or CI to silence a finding without
  explicit authorization. Never report an unverified check as passed.
- `rvt rules show <ruleId>` explains a finding; rerun one rule with
  `rvt check --rule <ruleId> --format json`.
- Never paste secret values from evidence, logs or environment files.
- The full loop is the `rvt-verify` skill (`skills/rvt-verify/SKILL.md`).
