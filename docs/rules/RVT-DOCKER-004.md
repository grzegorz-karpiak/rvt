# RVT-DOCKER-004 — Healthcheck binary missing from the final stage

- **Category:** `docker`
- **Default severity:** `high`
- **Since:** `0.4.0`
- **Applies to:** projects with a `Dockerfile`.

## What it checks

The `HEALTHCHECK` of the **final** Dockerfile stage is cross-checked against what that stage provides:

- **Healthcheck binary:** the first meaningful token of the healthcheck command, in exec (`HEALTHCHECK CMD ["curl", …]`) and shell (`HEALTHCHECK CMD curl … || exit 1`) form, with the optional `CMD`/`CMD-SHELL` prefixes of the test array unwrapped. Flags and leading `NAME=value` assignments are skipped; a token with `$`, `*` or `(` is not trusted.
- **Known binaries:** only `curl` and `wget` are recognized, each mapped to its package.
- **Base image knowledge:** the base image of the final stage (with `FROM <stage>` aliases resolved) is checked against a small table of images whose contents are known: `debian` and `ubuntu` ship neither binary, `alpine` (any tag containing `alpine`) and `busybox` ship BusyBox `wget` but no `curl`.
- **Provided:** a binary is provided when a `RUN` package install in the final stage installs it (`apt-get install curl`, `apk add wget`, …), or a `COPY`/`ADD` in the final stage names it as a source or destination basename (`COPY --from=builder /usr/bin/curl /usr/local/bin/curl`).
- **Never fires:** when the base is unknown (distroless, `scratch`, `node:22`, vendor images), when the binary is not recognized, or when the healthcheck lives in a builder stage. RVT prefers silence over a guessed finding.

One finding per Dockerfile names the binary, the base image and the inspected evidence (package installs and copies found in the final stage). A project without a Dockerfile is `not_applicable` (reason: `no Dockerfile detected`); a Dockerfile that is neither the root `Dockerfile` nor built by a Compose service is not inspected (reason: `no Dockerfile at the project root or referenced by a Compose service`).

## Why RVT owns it

A healthcheck that calls an absent binary turns the container unhealthy forever, but the Dockerfile, the healthcheck and the base image all look valid on their own. The defect lives in the relationship between the healthcheck, the package installs and the copies of the final stage, which RVT already models without a Docker daemon.

## Evidence

```json
{
  "dockerfile": "Dockerfile",
  "healthcheck": "curl -f http://localhost:3000/ || exit 1",
  "binary": "curl",
  "baseImage": "debian:bookworm-slim",
  "installedPackages": "none",
  "copiedPaths": "/app (from build)"
}
```

Evidence is commands, package names and paths only: no source text and no file contents.

## Example

A final stage based on `debian:bookworm-slim` with no curl install and

```dockerfile
HEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1
```

produces one finding:

```text
RVT-DOCKER-004  Healthcheck binary missing from the final stage   Dockerfile:6
  HEALTHCHECK runs curl but the final stage (debian:bookworm-slim) neither
  installs nor copies it: debian:bookworm-slim ships no curl, and no RUN install
  or COPY/ADD provides it (inspected 0 package installs, 0 copies).
```

Adding `RUN apt-get install -y curl` or `COPY --from=builder /usr/bin/curl /usr/local/bin/curl` to the final stage removes the finding.

## Limitations

- Only the final stage is inspected; a binary installed in a builder stage must still be copied.
- Only `curl` and `wget` are recognized; other healthcheck commands never fire.
- Base image contents are known only for `debian`, `ubuntu`, `alpine` and `busybox`; every other base, including distroless and `scratch`, never fires.
- PATH is not resolved, directory copies are not expanded, and binaries downloaded or built by `RUN` are not recognized.
- A Dockerfile above 2 MiB is skipped with a note.

## Impact on the run

Default severity `high` equals the default blocking threshold (`failOn: "high"`), so a finding blocks the run (exit code 1). Notes (unreadable or oversized file, malformed Dockerfile) make the check `unavailable`, a warning that does not block. A project without an inspected Dockerfile is `not_applicable` and does not change the overall result.
