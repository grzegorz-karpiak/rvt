# Agent workflow

RVT is built for coding agents. It is deterministic and local-first and calls
no LLM: the agent is the consumer of its reports. The CLI is the interface -
stdout carries the machine payload, diagnostics go to stderr - so agents should
parse the JSON envelope instead of scraping the terminal output.

## The loop

1. `rvt check --profile quick --format json` while editing (quick is the
   default profile).
2. Read `overallStatus`, every `checks[].status` and every finding (rule id,
   severity, location, evidence, recommendation).
3. `rvt rules show <ruleId>` to open the rule behind a finding.
4. Fix the cause in the project - never the policy, the configuration or the
   rule selection.
5. `rvt check --rule <ruleId> --format json` to confirm the fix.
6. `rvt check --profile ci` before declaring completion (external tools and CI
   custom checks included).
7. Report what is still open and which checks could not run. `skipped`,
   `unavailable` and `error` mean not verified; `not_applicable` is not a pass.
   An honest "not verified" beats a false pass.

The `rvt-verify` skill (`skills/rvt-verify/SKILL.md`) packages this loop with
the six statuses, a do/don't list and non-negotiable safety rules, plus three
references: `findings.md`, `profiles.md` and `troubleshooting.md`.

## Install the skill

Host discovery is installation-specific, not automatic: RVT ships the skill
files but installs nothing into your agent's configuration.

- **Claude Code**: copy `skills/rvt-verify/` to `.claude/skills/rvt-verify/` in
  the project, or to `~/.claude/skills/rvt-verify/` for every project.
- **opencode**: copy it to `.opencode/skills/rvt-verify/` in the project (this
  repository does that with its own toolkit) or to the skills directory of your
  global configuration (`~/.config/opencode/skills/rvt-verify/` on
  Linux/macOS); the skill is then available through the `skill` tool.
- **Codex**: there is no skill directory to target - paste the `AGENTS.md`
  snippet below into the repository's `AGENTS.md` (or `~/.codex/AGENTS.md`).
- **Other hosts**: put the skill directory wherever the host discovers skills
  and/or paste the snippet into its project instructions file.

Project-relative paths work on every platform; use the host's documented
location for global installs (on Windows the global directories differ, e.g.
under `%USERPROFILE%`).

## AGENTS.md snippet

`docs/snippets/AGENTS.rvt.md` is a template for an `AGENTS.md` section that tells
an agent how to verify with RVT. The snippet is never written automatically:
RVT creates or modifies no `AGENTS.md` - paste it yourself and adapt it to the
project.

## Safety rules

The skill repeats these because they are non-negotiable:

- Never disable or weaken a rule, add a suppression, or edit `rvt.config.json`,
  policy or CI to silence a finding without explicit user authorization - and
  say so when it happens.
- Never report `skipped`, `not_applicable`, `unavailable` or `error` as passed.
- Never paste secret values from evidence, logs or environment files.
- Write only inside the project root.
