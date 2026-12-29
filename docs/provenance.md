# Provenance

This document describes how the RVT package is built and published, and what
consumers can trust about its origin.

## Build

RVT is a single TypeScript package compiled to `dist/` with
`tsc -p tsconfig.build.json`. The published tarball contains only the entries
listed in the `files` field of `package.json`:

- `bin/` — the `rvt` executable entry point (`bin/rvt.js`).
- `dist/` — compiled ESM output from `src/`.
- `schema/` — the generated JSON Schema files (`rvt-result.schema.json`,
  `rvt.config.schema.json`, `sarif-2.1.0.schema.json`).

Fixtures, tests, source files (`src/`), and configuration files
(`biome.json`, `tsconfig.json`, etc.) are **not** included in the tarball.

## Publishing

The package is published under the scope `@grzegorz-karpiak` as
`@grzegorz-karpiak/rvt` (executable `rvt`). During the beta it is published
to the `next` tag:

```
npm publish --tag next
```

The actual `npm publish` step is performed by the maintainer using their own
npm credentials. No tokens, keys, or credentials are stored in the repository.

## Trust boundary

- RVT is built from source; no prebuilt binaries are included.
- External tools (Knip, Trivy, actionlint, zizmor) are discovered on the host
  at run time and are **not** bundled or redistributed.
- The tarball contains no secret values, no `.env*` files, and no generated
  state (`.rvt/`).
- Installing the package does not execute project scripts (postinstall is not
  used).

## Reproducibility

A clean install from the tarball is reproducible:

```bash
npm install @grzegorz-karpiak/rvt@next
npx rvt --version
npx rvt check --root <project>
```
