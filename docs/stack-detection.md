# Stack detection

`rvt stack` and the `stack` section of `rvt check` share one detector
(`src/core/stack/`). It reads project metadata only - manifests, lockfile names
and config-file presence - and never reads `.env*` files. There is no network
call and no LLM. Output is deterministic, and evidence/workspace paths are
repository-relative POSIX on all platforms (`root` itself is absolute).

## The StackModel

Each run produces one `StackModel` (`src/core/stack/model.ts`), which is also
part of result contract v1:

| Field | Meaning |
| --- | --- |
| `root` | Absolute, normalized project root. |
| `packageManagers` | Detected managers, with an optional declared version and evidence. |
| `languages` | `javascript` and, when signalled, `typescript`, each with evidence. |
| `workspaces` | The root node (`.`) plus every discovered workspace, sorted by id. |
| `applications` | One node per workspace with at least one detected framework. |
| `infrastructure` | Dockerfile, Compose and GitHub Actions workflow paths. |
| `ambiguity` | Conflicts that RVT refuses to resolve silently. |

### Evidence

| Kind | Emitted for |
| --- | --- |
| `manifest-dependency` | A dependency, or the `packageManager` field, in a `package.json`. |
| `config-file` | An existing configuration file (`tsconfig.json`, `next.config.mjs`, ...). |
| `lockfile` | A lockfile that names a package manager. |
| `file-presence` | The root `package.json` that makes this a Node.js project. |
| `workspace-glob` | Reserved in contract v1; not emitted yet. |
| `tool-config` | Reserved in contract v1; not emitted yet. |

An evidence item carries a path and a short safe `detail`. File contents and
`.env*` values are never copied into it.

## Ignore policy and the walker

Workspace and infrastructure discovery share the pruned walker
(`src/core/stack/walk.ts`) and the policy (`src/core/stack/ignore.ts`).

Default ignored directory names, at any depth: `.cache`, `.git`, `.next`,
`.nuxt`, `.output`, `.turbo`, `build`, `coverage`, `dist`, `node_modules`, `out`,
`vendor`.

`--ignore <glob>` (repeatable, `rvt stack` only) adds root-relative POSIX globs:

- `*` and `?` match within one path segment; `**` matches zero or more segments.
- A pattern without `/` matches a segment at any depth (gitignore-like); a
  pattern with `/` is anchored at the project root.
- Absolute paths, Windows drive paths and `..` segments are rejected with exit
  code 2 before any discovery starts.

Ignored directories are pruned before they are entered, never filtered after a
full walk (an instrumented counter test proves it). Symlinks are never followed,
directory entries are visited in sorted order, and traversal never leaves the
root.

## Package managers

| Signal | Manager |
| --- | --- |
| `package-lock.json`, `npm-shrinkwrap.json` | `npm` |
| `pnpm-lock.yaml` | `pnpm` |
| `yarn.lock` | `yarn` |
| `bun.lock`, `bun.lockb` | `bun` |
| `packageManager` field (`name@version`) | that manager, with the version |

Only root-level files are inspected. When several managers are signalled, all
are listed and one `package-manager` ambiguity record names the candidates; RVT
never picks a winner. A workspace gets a `packageManager` only when exactly one
manager was detected.

## Workspaces

- Sources: `pnpm-workspace.yaml` (`packages:` sequence) and
  `package.json#workspaces` (array form or `{ "packages": [...] }`), which npm,
  Yarn and Bun share.
- The root is always workspace node `.` with kind `root`.
- Globs from all sources are applied; a directory joins only when it contains a
  readable `package.json`. Matched directories without a manifest are skipped.
- When both sources exist with different glob sets, RVT applies all of them and
  records a `workspace-sources` ambiguity instead of silently dropping one.
- Non-root nodes start as `workspace` and are refined to `application` (has a
  framework) or `library` (has none) after framework detection.

## Frameworks and applications

A framework is signalled by any dependency in `dependencies`,
`devDependencies`, `peerDependencies` or `optionalDependencies`, or by an
existing config file:

| Framework | Dependency | Config files | Runtime |
| --- | --- | --- | --- |
| `next` | `next` | `next.config.js`, `.mjs`, `.ts` | browser |
| `react` | `react` | — | browser |
| `nestjs` | `@nestjs/core` | `nest-cli.json` | node |
| `vue` | `vue` | — | browser |
| `vite` | `vite` | `vite.config.js`, `.mjs`, `.ts` | browser |
| `fastify` | `fastify` | — | node |
| `express` | `express` | — | node |

Each framework is detected independently and listed with its evidence. Every
workspace with at least one framework becomes an application node whose
`runtime` is:

- `node` or `browser` when all detected frameworks agree;
- `unknown` plus a `framework-runtime` ambiguity when node and browser
  frameworks are mixed.

React and Vue declared in the same workspace always produce a
`framework-conflict` ambiguity. RVT reports the conflict; it does not choose.

## Infrastructure

Discovered by name with the shared walker, never by reading contents:

- Dockerfiles: basename `Dockerfile` or `Dockerfile.*`.
- Compose: basenames matching `^(docker-compose|compose)(\.[^/]+)?\.(yml|yaml)$`
  (for example `compose.yaml`, `docker-compose.override.yml`).
- GitHub Actions: `.github/workflows/<name>.yml|yaml` directly under that
  directory.

## Determinism

`sortStack` (`src/core/stack/model.ts`) canonicalizes every array before output:

- package managers in `npm`, `pnpm`, `yarn`, `bun` order;
- evidence by path, kind, detail;
- workspaces and applications by id; frameworks by name;
- infrastructure paths lexicographically;
- ambiguity records by kind, message, candidates.

Comparisons are locale-independent, paths are POSIX, and the model contains no
timestamps or random ids, so two runs over the same tree produce byte-identical
JSON.

## Ambiguity policy

| Kind | Cause |
| --- | --- |
| `package-manager` | Several lockfiles or a conflicting `packageManager` field. |
| `workspace-sources` | `pnpm-workspace.yaml` and `package.json#workspaces` disagree. |
| `framework-runtime` | Node and browser frameworks in one workspace. |
| `framework-conflict` | React and Vue in one workspace. |

Ambiguity is a result, not a failure: it is printed with its candidates and a
resolution hint, and the exit code stays 0.

## CLI

```text
rvt stack [--root <dir>] [--format terminal|json] [--output <file>]
          [--color auto|always|never] [--ignore <glob>]...
```

- `--root`, `--format`, `--output` and `--color` are accepted before or after
  the command name; `--ignore` must follow the `stack` command.
- `--format json` prints exactly one `StackModel` document, never colored. There
  is no result envelope because no checks run.
- `--format sarif` is refused with exit code 2 and empty stdout.
- `--output` writes the report atomically, keeps stdout empty and names the file
  on stderr.
- Exit codes: `0` success (ambiguity included), `2` invalid root, unsupported
  project, refused format, invalid ignore pattern or write failure, `130`
  interrupted (SIGINT).
- `rvt check` embeds the same model under `stack` in its JSON envelope and uses
  the default ignore policy (it has no `--ignore`).

## Limitations

- Detection is metadata-based: a declared dependency counts even when unused,
  and versions are not resolved.
- Only root lockfiles identify a package manager.
- `pnpm-workspace.yaml` parsing is minimal: the `packages:` sequence only, no
  negation patterns and no full YAML.
- Workspace globs support `*`, `?` and `**`; brace sets and extglobs are not
  expanded.
- No config-based ignores until `rvt.config.json` lands (stage 4), and no
  dependency-graph analysis.
- Symlinked directories and files are skipped by design.
- An unparseable `package.json` is not a detection failure: `RVT-PKG-001`
  reports it, while discovery treats the manifest as absent.
