# RVT-CI-001 — Workflow runs a package script that does not exist

- **Category:** `ci`
- **Default severity:** `high`
- **Since:** `0.5.0`
- **Applies to:** projects with GitHub Actions workflows (`.github/workflows/*.yml|yaml`).

## What it checks

Every discovered workflow is parsed as data (nothing is executed) and each `run` script is split on newlines and shell separators (`&&`, `||`, `;`, `|`). Leading environment assignments (`CI=1 …`) and flags (`--silent`) are skipped, then the documented package-manager forms are recognized:

| Form | Script checked |
| --- | --- |
| `npm run <script>`, `pnpm run <script>`, `yarn run <script>`, `bun run <script>` | `<script>` |
| `npm test`, `pnpm test`, `yarn test`, `bun test` | `test` |

For each recognized call the effective working directory decides which manifest is read: step `working-directory` > job `defaults.run.working-directory` > workflow `defaults.run.working-directory` > project root. The **nearest** `package.json` from that directory up to the root supplies the known scripts (lookups are cached per directory). A call to a script the manifest does not define produces one finding at the step's line.

Nothing is reported when:

- There are no workflow files: the check is `not_applicable` (reason: `no GitHub Actions workflows`).
- The script exists in the nearest manifest.
- The call cannot be evaluated statically: a `${{ }}` command or script name, or `npm run` without a script, is recorded as a note, never a finding. No `package.json` above the directory, a manifest that is not a JSON object, an unreadable manifest and a working directory that escapes the root are also notes.
- A workflow file is invalid YAML or larger than the inspection limit: a note for that file, the other files are still checked.

The rule never opens `.env*` files: only discovered workflow paths and `package.json` files are read.

## Why RVT owns it

A workflow step and the `scripts` block it calls are two files maintained by different people, and a renamed or deleted script fails only in CI, after the push. `actionlint` validates the workflow syntax but knows nothing about the manifest; the package manager resolves the script only when the workflow actually runs. RVT already parses both files offline, so the cross-check is cheap and deterministic.

## Evidence

```json
{
  "workflow": ".github/workflows/missing-script.yml",
  "step": 3,
  "manager": "npm",
  "script": "does-not-exist",
  "packageJson": "package.json"
}
```

Evidence is identifiers and locations only: no script bodies and no file contents.

## Example

`fixtures/github-workflows` has a root manifest with `build`, `test` and `lint` scripts and a `apps/web` workspace with only `build`:

```yaml
# .github/workflows/missing-script.yml
- run: pnpm run lint          # ok: root has "lint"
- run: npm run does-not-exist # finding
```

```yaml
# .github/workflows/workspace.yml (job default: apps/web)
- run: pnpm run build        # ok: apps/web has "build"
- run: npm run test         # finding: apps/web has no "test"
```

The second case is the point of the nearest-manifest rule: the root defines `test`, but the step runs in the workspace, so the workspace manifest decides.

## Limitations

- Only the documented package-manager forms are recognized; a bare `pnpm <script>`, a flag before the subcommand or an alias is ignored.
- `cd` inside a `run` script is not followed; only the declared working directories count.
- Shell aliases, functions and variables are not expanded.
- The nearest `package.json` is used, not the workspace graph: a script defined in a sibling workspace is reported as missing.
- Workflows are data: RVT never runs a workflow, an action or a script, and never interpolates `${{ }}`.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`), so a finding blocks the run (exit code 1). Notes (dynamic calls, missing manifest, invalid YAML) make the check `unavailable`, a warning that does not block. A project without workflows is `not_applicable` and does not change the overall result.
