# Process execution

RVT runs external tools through exactly one boundary: `runProcess` in
`src/process/exec.ts`. Nothing in RVT executes a command any other way, and no
string is ever handed to a shell.

## Contract

```ts
interface ProcessSpec {
  command: string; // executable name or path, resolved through PATH/PATHEXT
  args: readonly string[]; // literal arguments
  cwd: string;
  env?: NodeJS.ProcessEnv; // overrides merged over the inherited environment
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  signal?: AbortSignal;
}

type ProcessResult = ProcessSuccess | ProcessFailure;
```

`runProcess` never rejects. A missing executable, a timeout, an output overflow
or an abort is a typed failure result, so every caller decides how to report it.
Exit codes are data: a non-zero exit is a normal success result and the adapter
interprets it.

Both variants carry the captured `stdout`/`stderr`, their truncation flags,
`exitCode`, `signal` and `durationMs`.

## Guarantees

- **No shell.** `command` and `args` are passed as an array; arguments can never
  become commands, and nothing is interpolated. On Windows, `cross-spawn`
  resolves `.cmd`/`.bat` shims without a shell string.
- **Explicit environment.** The child inherits `process.env` with the caller's
  overrides on top. The environment is never printed; sensitive values are
  redacted before any output is shown (see below).
- **No stdin.** stdin is closed; tools cannot wait for input.
- **Bounded output.** stdout and stderr are capped by bytes and the cap is never
  exceeded: the last chunk is trimmed, the process tree is killed and the result
  is `RVT_OUTPUT_LIMIT`. Output is decoded as UTF-8.
- **Timeout with tree kill.** Every run has a timeout. On expiry the whole
  process tree is killed: on POSIX the child leads its own process group and the
  group is killed; on Windows `taskkill /pid <pid> /T /F` walks the tree.
- **Abort.** A pre-aborted signal returns `RVT_PROCESS_INTERRUPTED` without
  spawning anything; aborting a running process kills the tree the same way. The
  CLI turns an interrupted run into exit code `130` after writing the report.

## Failure codes

| Code | Meaning |
| --- | --- |
| `RVT_PROCESS_TIMEOUT` | The run exceeded `timeoutMs`; the tree was killed. |
| `RVT_OUTPUT_LIMIT` | stdout or stderr exceeded its byte cap; the tree was killed. |
| `RVT_PROCESS_SPAWN` | The executable could not be started. |
| `RVT_PROCESS_INTERRUPTED` | The run was aborted before or during execution. |

Adapters map these failures to an `error` check with the code and a message;
they never become `passed` or an empty report.

## Redaction

Captured tool output is untrusted and may contain secrets. `src/process/redact.ts`
provides three layers, applied in this order before anything is bounded or
printed:

- Literal secrets: values of environment variables whose name looks sensitive
  (`sensitiveEnvValues`/`isSensitiveEnvName`: `SECRET`, `TOKEN`, `PASSWORD`,
  `API_KEY`, `PRIVATE_KEY`, `CREDENTIAL`, `AUTH`, `DSN`, ...), longest first, so
  an overlapping shorter value never wins. Only values are ever used; the
  environment object is never emitted.
- Structural patterns: private-key blocks, URL userinfo, `Bearer`/`Basic`/`Token`
  values, well-known token shapes (GitHub, npm, AWS, Slack, OpenAI-style, JWTs)
  and `key=value` assignments with a secret-like key.
- Bounding: `redactExcerpt` redacts first and then caps by code points, so a cut
  can never leave a secret prefix and never splits a multibyte character.

Redaction is defense in depth, not a guarantee: callers still must not put
secrets into arguments or messages.

## Obligations for callers

- Always pass a timeout and byte caps; there are no unbounded defaults.
- Treat `stdout`/`stderr` as untrusted text: parse defensively and validate
  every field.
- Never construct `command` or `args` from user input with shell quoting.
- Interpret `exitCode` explicitly; only `ok` says the process ran to completion.
- Map `ok: false` to an honest non-success status with a reason.
- Never write to the project tree from an adapter.

## Tests

`tests/integration/process.test.ts` covers echo, exit codes, timeout with a
grandchild process (the grandchild marker must never appear), output overflow on
both streams, spawn failure and abort. `tests/unit/redact.test.ts` covers every
redaction layer, each planted secret also asserted absent from the serialized
result.
