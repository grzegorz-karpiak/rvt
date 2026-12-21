# RVT-DOCKER-002 — Final stage runs an artifact it never provides

- **Category:** `docker`
- **Default severity:** `high`
- **Since:** `0.4.0`
- **Applies to:** projects with a `Dockerfile`.

## What it checks

The runtime command of the **final** Dockerfile stage is cross-checked against what that stage provides:

- **Runtime command:** the effective `CMD`/`ENTRYPOINT` pair with Docker semantics (`CMD` supplies default arguments to an exec-form `ENTRYPOINT`; a shell-form `ENTRYPOINT` ignores `CMD`). Both exec form and shell form are tokenized.
- **Path-like tokens:** a token is treated as a path when it is not a flag, contains no `$` or `*` shell expansion, and contains a `/`, starts with `.`, or ends with a runtime extension (`.js`, `.mjs`, `.cjs`, `.json`, `.sh`, `.py`, `.jar`, …). Bare binaries such as `node` or `sh` are never paths.
- **Resolution:** relative paths are resolved against the last `WORKDIR` of the final stage (`/` when none is set).
- **Provided:** a path is provided when a `COPY`/`ADD` destination in the final stage equals it or is a parent directory (including `COPY --from=<builder>`), or when a `RUN` command generates it: the command mentions the path or its directory, or it is a known build command (`npm/pnpm/yarn build`, `tsc`, `vite build`, `go build`, `cargo build`, `mvn`, `gradle`, `dotnet publish`, `make`) writing into a conventional output directory (`dist`, `build`, `out`, `.next`, `target`, `public`). `tsc --noEmit` never counts as generation.

One finding per Dockerfile lists every missing path with its `file:line`, so a reader sees the runtime command and the absent artifacts at once. A project without a Dockerfile is `not_applicable` (reason: `no Dockerfile detected`); a Dockerfile that is neither the root `Dockerfile` nor built by a Compose service is not inspected (reason: `no Dockerfile at the project root or referenced by a Compose service`).

## Why RVT owns it

Multi-stage Dockerfiles split "build" and "run" into different stages. When the final stage forgets a `COPY --from` or a build step, the image still builds and the failure appears only when the container starts. The Dockerfile alone looks coherent; the defect lives in the relationship between the runtime command and the final stage instructions, which RVT already models without a Docker daemon.

## Evidence

```json
{
  "dockerfile": "Dockerfile",
  "runtimeCommand": "node dist/index.js",
  "missingPaths": "/app/dist/index.js (Dockerfile:8)",
  "providedBy": "/app/node_modules (from build), package.json"
}
```

Evidence is paths, commands and locations only: no source text and no file contents.

## Example

A final stage with `WORKDIR /app`, `COPY package.json .` and `CMD ["node", "dist/index.js"]` produces one finding:

```text
RVT-DOCKER-002  Final stage runs an artifact it never provides   Dockerfile:8
  The final stage runs node dist/index.js but /app/dist/index.js (Dockerfile:8)
  is never copied or generated.
```

A final stage with `COPY --from=build /app/dist ./dist` or `RUN npm run build` before the same `CMD` produces no finding.

## Limitations

- Only the final stage is inspected; a command that intentionally runs an artifact from an earlier stage without copying it is a real defect anyway.
- The parser keeps the last `WORKDIR` per stage, so a `COPY` made before a later `WORKDIR` change is resolved against the last one.
- Artifact generation is heuristic: a `RUN` that installs dependencies while a segment of the target path coincidentally matches a mentioned directory may suppress a finding. RVT prefers silence over a guessed finding.
- Base image contents are never resolved; a path shipped by the base image (for example `/usr/local/bin/node`) is only checked when it is written as a path.
- Shell expansions, variables and globs are not resolved and are ignored rather than guessed.
- A Dockerfile above 2 MiB is skipped with a note.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`), so a finding blocks the run (exit code 1). Notes (unreadable or oversized file, malformed Dockerfile) make the check `unavailable`, a warning that does not block. A project without an inspected Dockerfile is `not_applicable` and does not change the overall result.
