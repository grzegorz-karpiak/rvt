# RVT-DOCKER-003 — Compose references missing build context or service

- **Category:** `docker`
- **Default severity:** `high`
- **Since:** `0.4.0`
- **Applies to:** projects with a Docker Compose file.

## What it checks

Every reference a Compose service makes to another file or service is resolved
relative to the Compose file's directory and checked on disk:

- **`build.context`** (default `.`) must exist and be a directory.
- **`build.dockerfile`** (default `Dockerfile`) is resolved relative to the build
  context, as Compose defines, and must exist as a file. It is only checked when
  the context itself is a usable directory, so one missing directory produces one
  finding, not a cascade.
- **`depends_on`** names must be defined by a service in the same directory.
  Override files are merged by Compose, so the union of all discovered Compose
  files in a directory counts.
- **`env_file`** paths must exist as files. The file is never opened: only its
  name is checked.

Each broken reference is one finding with the evidence `composeFile`,
`service`, `reference`, `expectedPath` and `exists: false`. A project without a
Compose file is `not_applicable` (reason: `no Docker Compose file detected`).

Remote build contexts (git or HTTP URLs), absolute paths, paths escaping the
project root and interpolated references (`$VAR`) are recorded as notes, never as
findings: RVT never inspects anything outside the project root. Invalid YAML is a
bounded note, not a crash.

## Why RVT owns it

A Compose file that names a context, Dockerfile, service or env_file that does
not exist is valid YAML and fails only when someone runs `docker compose up`.
RVT already discovers Compose files and models their services, so it can resolve
the references deterministically without a Docker daemon, without building an
image and without reading the referenced files.

## Evidence

```json
{
  "composeFile": "docker-compose.yml",
  "service": "web",
  "reference": "build.context: ./apps/web",
  "expectedPath": "apps/web",
  "exists": false
}
```

Evidence is reference names and resolved paths only: no source text and no file
contents.

## Example

```text
RVT-DOCKER-003  Compose references missing build context or service  docker-compose.yml:4
  Compose service "web" builds from context "./apps/web", which is missing or not a directory.
```

A Compose project whose context, Dockerfile, `depends_on` services and
`env_file` paths all exist produces no finding.

## Limitations

- Compose `extends`, `include` and profiles are not resolved; a service defined
  through them may be reported as missing.
- `dockerfile_inline` is not modeled: a service that uses it and has no
  `dockerfile` may be reported for a missing default `Dockerfile`.
- `env_file` entries with `required: false` are not distinguished from required
  ones.
- Remote contexts, absolute paths and root-escaping paths are notes; they are
  never inspected.
- Existence is checked with `stat`, which follows symlinks.
- Files above 2 MiB Compose input limit are skipped with a note.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`),
so a finding blocks the run (exit code 1). Notes (remote reference, unreadable
file, invalid YAML) make the check `unavailable`, a warning that does not block.
A project without a Compose file is `not_applicable` and does not change the
overall result.
