# Docker/Compose cross-layer checks

RVT checks the relationships *between* an application's source, its Dockerfile stages and its Compose services. Nothing is built, pulled or run: the Dockerfile and Compose files are parsed as text, and no Docker daemon is ever contacted.

## The four rules

| Rule | Joins | Fires when |
|---|---|---|
| [`RVT-DOCKER-001`](./rules/RVT-DOCKER-001.md) | app listen ports, final-stage `EXPOSE`, Compose ports | at least two sources have facts and no port is common to all |
| [`RVT-DOCKER-002`](./rules/RVT-DOCKER-002.md) | final-stage `CMD`/`ENTRYPOINT`, `COPY`/`ADD`, `RUN` | the runtime command references a path the stage never copies or generates |
| [`RVT-DOCKER-003`](./rules/RVT-DOCKER-003.md) | Compose `build.context`, `build.dockerfile`, `depends_on`, `env_file` | a reference is missing or has the wrong kind |
| [`RVT-DOCKER-004`](./rules/RVT-DOCKER-004.md) | final-stage `HEALTHCHECK`, package installs, copies, known base images | a known base lacks the binary and nothing installs or copies it |

Each rule documents its own heuristic, evidence and limitations. The shared principles:

- **Evidence over guesses.** A finding always names the file, the line where possible and the facts it joined; when a fact cannot be proven (a dynamic port, an interpolated reference, an unknown base image) RVT stays silent or emits a note.
- **Honest absence.** No Dockerfile or Compose file means `not_applicable` with a reason, never a failure.
- **No daemon, no network.** Dockerfiles and Compose files are read as text; referenced files are `stat`ed at most (`RVT-DOCKER-003` never opens `env_file`).
- **Bounded input.** Files above 2 MiB are skipped with a note; malformed Dockerfiles or YAML become notes, never a crash.

## Dockerfile and Compose parsing

The Dockerfile parser (`src/checks/docker/parse-dockerfile.ts`) builds a stage model: `FROM … AS`, `COPY`/`ADD` with `--from`, `RUN` commands and the package installs they contain, `EXPOSE`, `WORKDIR`, `CMD`/`ENTRYPOINT` and `HEALTHCHECK`. Comments, line continuations and case-insensitive instructions are handled; unsupported instructions are ignored rather than half-parsed.

The Compose parser (`src/checks/compose/parse-compose.ts`) reads services, `build.context`/`dockerfile`, short and long `ports`, `depends_on`, `env_file` and `healthcheck` with the `yaml` package (D-109). Anchors and merge keys are expanded, environment values are never returned, and referenced files are never opened.

## Fixtures

| Fixture | Demonstrates |
|---|---|
| `fixtures/docker-compose-app` | consistent control: all four rules pass |
| `fixtures/port-mismatch` | `RVT-DOCKER-001`: app 8080 vs `EXPOSE`/Compose 3000 |
| `fixtures/docker-missing-dist` | `RVT-DOCKER-002`: final stage runs `dist/index.js` without copying it |
| `fixtures/docker-healthcheck-missing` | `RVT-DOCKER-004`: `curl` healthcheck on a base without curl |
| `fixtures/compose-broken-refs` | `RVT-DOCKER-003`: missing context, Dockerfile, service and `env_file` |

`tests/e2e/check-docker.test.ts` runs `rvt check` on each fixture and asserts the per-rule statuses and findings.

## Statuses and exit codes

- All Docker rules default to severity `high`, which equals the default `--fail-on high`: a finding blocks the run (exit `1`).
- A note (unreadable or oversized file, malformed Dockerfile or YAML) makes the check `unavailable`, a warning that does not block.
- `not_applicable` (no Dockerfile, no Compose file) does not change the overall result.

## What RVT never does

- It never builds an image, pulls an image, starts a container or talks to a Docker daemon.
- It never resolves image contents beyond the small known-base table of `RVT-DOCKER-004`.
- It never echoes Dockerfile instruction text that might contain `ARG`/`ENV` secrets; parse errors carry `file:line` and a reason only.

## Limits

- Only the final Dockerfile stage is inspected by the port, artifact and healthcheck rules.
- Compose `extends`, `include`, profiles, `dockerfile_inline` and remote build contexts are not resolved.
- Heredocs and BuildKit-specific Dockerfile syntax beyond what the four rules need are ignored or documented as limitations per rule.
