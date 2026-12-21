# RVT-ENV-002 — Compose environment name not documented

- **Category:** `environment`
- **Default severity:** `medium`
- **Since:** `0.3.0`
- **Applies to:** repositories with Docker Compose files and a `.env.example` at the project root.

## What it checks

Every Compose file discovered by stack detection (`docker-compose*.yml`, `compose*.yaml`, and the variants in between) is parsed with a real YAML parser. For each service:

- `environment` in map form → every key;
- `environment` in list form → the key part of `KEY=value`, or the whole entry for `KEY`;
- `env_file` (string, list, or `path:` object) → the file names only; the files are never opened.

`.env.example` is parsed for names only. Each Compose key that is absent from it becomes one finding per Compose file, service and key, located at the key's line. Duplicates are collapsed, so the same key in two services is two findings but two spellings in one service are one.

`env_file` references are recorded but not checked: the variables inside those files are unknowable without reading them, which RVT never does. A repository without a Compose file, or without `.env.example`, is `not_applicable`.

An unparseable or unreadable Compose file is a note with the file and line only (never the YAML text): the check is then `unavailable`, never a silent pass.

## Why RVT owns it

Compose and the environment contract live in different files owned by different people; nothing checks them together. RVT already discovers Compose files deterministically, and comparing names is cheap while reading values is exactly what a verification tool must not do.

## Evidence

```json
{
  "service": "web",
  "key": "API_TOKEN",
  "composeFile": "docker-compose.yml",
  "documented": false
}
```

No Compose value and no `.env.example` value is ever copied into evidence, messages or notes.

## Example

`fixtures/compose-env` documents `API_URL` and `DEBUG`; `web` sets an undocumented `API_TOKEN` and `worker` an undocumented `WORKER_TOKEN`:

```text
2 findings:
  RVT-ENV-002  web     API_TOKEN     docker-compose.yml:6
  RVT-ENV-002  worker  WORKER_TOKEN  docker-compose.yml:11
```

`fixtures/compose-env-documented` is the passing control.

## Limitations

- Only `.env.example` at the project root is consulted.
- `env_file` contents are never read; variables provided by external orchestration cannot be known.
- `${VAR}` interpolation in other Compose fields is out of scope in the MVP; values are never validated.
- Files above 2 MiB are skipped with a note; the shared ignore policy decides which Compose files are seen.

## Impact on the run

Default severity `medium` is below the default blocking threshold, so findings are warnings unless `--fail-on medium` or a stricter policy is used. A note makes the check `unavailable` (a warning). A repository without Compose files or `.env.example` is `not_applicable` and does not change the overall result.
