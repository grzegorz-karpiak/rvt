# RVT-DOCKER-001 — Container port declarations disagree

- **Category:** `docker`
- **Default severity:** `high`
- **Since:** `0.4.0`
- **Applies to:** projects with a `Dockerfile` or a Docker Compose file.

## What it checks

Three sources of container-side ports are compared:

- **Application:** static listen calls in non-ignored JS/TS sources: `server.listen(3000)`, `server.listen("3000")`, `fastify.listen({ port: 3000 })`, and `server.listen(PORT)` when `const PORT = 3000` is declared in the same file (one hop only).
- **Dockerfile:** `EXPOSE` ports of the **final** stage, TCP only; a range such as `EXPOSE 3000-3005` is compared as a range.
- **Compose:** the container-side (`target`) port of every service that has a `build` section, TCP only. The published host port and services without a build section (a database, for example) are not compared.

A finding is reported only when at least two sources have facts and no port is common to all of them. The single finding lists every fact (port and `file:line`), so a reader sees all three declarations at once. When the sources share at least one port but not all of them, the disagreement becomes a note instead of a finding. A project with neither a Dockerfile nor a Compose file is `not_applicable` (reason: `no Dockerfile or Docker Compose file detected`).

Listen calls that depend on the environment or on computed values (`server.listen(process.env.PORT)`, an imported constant) are recorded as notes, never as ports: RVT cannot prove the value at check time.

## Why RVT owns it

The port an application listens on, the port an image exposes and the port Compose maps live in three different files written by three different tools. Each file is valid on its own, and the failure only appears when a container is unreachable after deploy. RVT already models the stack and both file formats, so it can join them deterministically without building an image or talking to a Docker daemon.

## Evidence

```json
{
  "applicationPorts": "3000 (src/index.ts:5)",
  "dockerfilePorts": "8080 (Dockerfile:12)",
  "composePorts": "3000 (docker-compose.yml:9)",
  "sources": "dockerfile:Dockerfile, compose:docker-compose.yml:web, application"
}
```

Evidence is ports and locations only: no source text and no file contents.

## Example

An application calling `app.listen(3000)` with `EXPOSE 8080` in the final stage produces one finding:

```text
RVT-DOCKER-001  Container port declarations disagree   Dockerfile:12
  Port declarations disagree: Dockerfile exposes 8080 (Dockerfile:12);
  Compose maps 3000 (docker-compose.yml:9); application listens on 3000 (src/index.ts:5).
```

A consistent project (listen `3000`, `EXPOSE 3000`, Compose `3000:3000`) produces no finding.

## Limitations

- Only static listen forms are proven; env-dependent and computed ports stay notes.
- Only the final Dockerfile stage is compared; `EXPOSE` in builder stages is ignored.
- Compose services without `build`, published host ports, UDP ports and Compose `extends`/profiles are not compared.
- Listen detection is syntactic (`*.listen(...)`); an unrelated method with that name and a numeric argument would be treated as a port fact.
- Files above 2 MiB are skipped with a note, and the shared ignore policy (plus `--ignore`/`ignore.paths`) decides which source files are scanned.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`), so a finding blocks the run (exit code 1). Notes (dynamic listen port, partial mismatch, unreadable file) make the check `unavailable`, a warning that does not block. A project without a Dockerfile or Compose file is `not_applicable` and does not change the overall result.
