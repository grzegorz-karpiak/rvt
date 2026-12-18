/** Marker substituted for every redacted value. */
export const REDACTED = "[REDACTED]";

export interface RedactOptions {
  /** Literal secret values, typically from `sensitiveEnvValues`; the longest match wins. */
  secrets?: Iterable<string>;
  /** Literal values shorter than this are ignored to avoid over-redaction. Defaults to 4. */
  minSecretLength?: number;
}

export interface RedactionResult {
  text: string;
  /** Number of spans replaced; greater than zero means the output was redacted. */
  redactions: number;
}

const DEFAULT_MIN_SECRET_LENGTH = 4;

/** Env names that carry secrets, per planning/integrations-plan.md §7. */
const SENSITIVE_ENV_NAME =
  /(SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|AUTH|DSN)/i;

/** True when an env *name* looks like it carries a secret. The value is never inspected. */
export function isSensitiveEnvName(name: string): boolean {
  return SENSITIVE_ENV_NAME.test(name);
}

/**
 * Values of sensitive-named env entries, deduplicated in env order. Only values are
 * returned: the env object is never emitted, and non-sensitive entries are skipped.
 */
export function sensitiveEnvValues(env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.length > 0 && isSensitiveEnvName(name)) {
      values.add(value);
    }
  }
  return [...values];
}

/** Key names whose assigned value is a secret; the name itself stays readable. */
const SECRET_KEY_NAME =
  "[A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth|dsn)[A-Za-z0-9_]*";

interface PatternPass {
  regex: RegExp;
  replacement: string;
}

/**
 * Ordered defense in depth, applied after literal secrets. The token-shape list is
 * pinned by tests and can grow without changing the public API; it never replaces
 * redaction of literal env values.
 */
const PATTERN_PASSES: readonly PatternPass[] = [
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: REDACTED,
  },
  { regex: /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, replacement: `$1${REDACTED}@` },
  { regex: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: `$1 ${REDACTED}` },
  {
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: REDACTED,
  },
  { regex: /\bnpm_[A-Za-z0-9]{20,}\b/g, replacement: REDACTED },
  { regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: REDACTED },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: REDACTED },
  { regex: /\bsk[_-][A-Za-z0-9_-]{20,}\b/g, replacement: REDACTED },
  {
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: REDACTED,
  },
  {
    regex: new RegExp(
      String.raw`\b(${SECRET_KEY_NAME})(["']?\s*[:=]\s*)(["'])(?!(?:\[REDACTED\]|Bearer\b|Basic\b|Token\b))([^"'\r\n]{4,})\3`,
      "gi",
    ),
    replacement: `$1$2$3${REDACTED}$3`,
  },
  {
    regex: new RegExp(
      String.raw`\b(${SECRET_KEY_NAME})(["']?\s*[:=]\s*)(?!\[REDACTED\])(?!(?:Bearer|Basic|Token)\b)([^\s"']{4,})`,
      "gi",
    ),
    replacement: `$1$2${REDACTED}`,
  },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Deduplicated, longest first, so an overlapping shorter secret never wins. */
function prepareSecrets(secrets: Iterable<string>, minLength: number): string[] {
  const unique = new Set<string>();
  for (const secret of secrets) {
    if (secret.length >= minLength) {
      unique.add(secret);
    }
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

interface PassResult {
  text: string;
  count: number;
}

function applyPass(text: string, regex: RegExp, replacement: string): PassResult {
  const matches = text.match(regex);
  if (matches === null) {
    return { text, count: 0 };
  }
  return { text: text.replace(regex, replacement), count: matches.length };
}

/**
 * Redacts captured tool output before it becomes evidence or a user-visible reason:
 * literal secrets, private key blocks, URL userinfo, authorization values, well-known
 * token shapes and secret assignments. Deterministic and dependency-free.
 */
export function redactSecrets(text: string, options: RedactOptions = {}): RedactionResult {
  const secrets = prepareSecrets(
    options.secrets ?? [],
    options.minSecretLength ?? DEFAULT_MIN_SECRET_LENGTH,
  );
  let output = text;
  let redactions = 0;

  if (secrets.length > 0) {
    const literal = applyPass(
      output,
      new RegExp(secrets.map(escapeRegExp).join("|"), "g"),
      REDACTED,
    );
    output = literal.text;
    redactions += literal.count;
  }

  for (const pass of PATTERN_PASSES) {
    const applied = applyPass(output, pass.regex, pass.replacement);
    output = applied.text;
    redactions += applied.count;
  }

  return { text: output, redactions };
}

/**
 * Redacts first, then bounds the result to `maxLength` code points (marker included),
 * so a cut can never leave a secret prefix. Never splits a multibyte code point.
 */
export function redactExcerpt(
  text: string,
  maxLength: number,
  options: RedactOptions = {},
): RedactionResult {
  const redacted = redactSecrets(text, options);
  return { text: boundText(redacted.text, maxLength), redactions: redacted.redactions };
}

function boundText(text: string, maxLength: number): string {
  if (maxLength <= 0) {
    return "";
  }
  const codePoints = Array.from(text);
  if (codePoints.length <= maxLength) {
    return text;
  }
  return `${codePoints.slice(0, maxLength - 1).join("")}…`;
}
