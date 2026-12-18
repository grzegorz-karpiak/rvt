import { describe, expect, it } from "vitest";
import {
  isSensitiveEnvName,
  REDACTED,
  type RedactionResult,
  redactExcerpt,
  redactSecrets,
  sensitiveEnvValues,
} from "../../src/process/redact.js";

/** Every redaction path must survive a search of the serialized result for the secret. */
function expectNoSecret(result: RedactionResult, ...secrets: string[]): void {
  const serialized = JSON.stringify(result);
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }
}

describe("redactSecrets: literal secrets", () => {
  it("replaces every occurrence and counts them", () => {
    const result = redactSecrets("a hunter2hunter2 b hunter2hunter2", {
      secrets: ["hunter2hunter2"],
    });
    expect(result.text).toBe(`a ${REDACTED} b ${REDACTED}`);
    expect(result.redactions).toBe(2);
    expectNoSecret(result, "hunter2hunter2");
  });

  it("prefers the longest matching secret", () => {
    const result = redactSecrets("x abc123def456 y", { secrets: ["abc123", "abc123def456"] });
    expect(result.text).toBe(`x ${REDACTED} y`);
    expect(result.redactions).toBe(1);
  });

  it("treats secrets as literal text, not patterns", () => {
    const result = redactSecrets("pw p@ss.*(word) end", { secrets: ["p@ss.*(word)"] });
    expect(result.text).toBe(`pw ${REDACTED} end`);
  });

  it("ignores values shorter than minSecretLength by default and honors a lower threshold", () => {
    expect(redactSecrets("code abc here", { secrets: ["abc"] }).text).toBe("code abc here");
    expect(redactSecrets("code abc here", { secrets: ["abc"], minSecretLength: 1 }).text).toBe(
      `code ${REDACTED} here`,
    );
  });

  it("ignores empty secrets and deduplicates repeated ones", () => {
    const result = redactSecrets("value hunter2hunter2", {
      secrets: ["", "hunter2hunter2", "hunter2hunter2"],
    });
    expect(result.text).toBe(`value ${REDACTED}`);
    expect(result.redactions).toBe(1);
  });
});

describe("environment helpers", () => {
  it("recognizes sensitive env names case-insensitively", () => {
    for (const name of [
      "GITHUB_TOKEN",
      "DB_PASSWORD",
      "API_KEY",
      "APIKEY",
      "PRIVATE_KEY",
      "AWS_CREDENTIALS",
      "AUTHORIZATION",
      "SENTRY_DSN",
      "db_password",
    ]) {
      expect(isSensitiveEnvName(name), name).toBe(true);
    }
    for (const name of ["PATH", "HOME", "NODE_ENV", "CI"]) {
      expect(isSensitiveEnvName(name), name).toBe(false);
    }
  });

  it("returns only values of sensitive-named entries, deduplicated", () => {
    const env = {
      PATH: "/usr/bin",
      GITHUB_TOKEN: "ghp_value_one",
      DB_PASSWORD: "pw",
      AUTH_TOKEN: "ghp_value_one",
      EMPTY_SECRET: "",
      API_KEY: "api-value",
    };
    expect(sensitiveEnvValues(env)).toEqual(["ghp_value_one", "pw", "api-value"]);
  });
});

describe("redactSecrets: structured patterns", () => {
  it("redacts URL userinfo but keeps scheme, host and path", () => {
    expect(redactSecrets("clone https://user:s3cret@example.com/repo.git").text).toBe(
      "clone https://[REDACTED]@example.com/repo.git",
    );
    expect(redactSecrets("https://user@example.com/x").text).toBe(
      "https://[REDACTED]@example.com/x",
    );
  });

  it("redacts authorization values but keeps the scheme word", () => {
    expect(redactSecrets("Authorization: Bearer abcdefgh12345").text).toBe(
      "Authorization: Bearer [REDACTED]",
    );
    expect(redactSecrets("curl -H 'Authorization: Basic dXNlcjpwYXNz'").text).toBe(
      "curl -H 'Authorization: Basic [REDACTED]'",
    );
  });

  it("redacts well-known token shapes", () => {
    const tokens = [
      `ghp_${"a".repeat(36)}`,
      `npm_${"b".repeat(36)}`,
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-123456789012-abcdefghijkl",
      `sk_live_${"c".repeat(24)}`,
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ];
    for (const token of tokens) {
      const result = redactSecrets(`remote ${token} done`);
      expect(result.text, token).toBe(`remote ${REDACTED} done`);
      expectNoSecret(result, token);
    }
  });

  it("redacts a multi-line private key block", () => {
    const block =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----";
    const result = redactSecrets(`key:\n${block}\nend`);
    expect(result.text).toBe(`key:\n${REDACTED}\nend`);
    expectNoSecret(result, "MIIEpAIBAAKCAQEA1234567890");
  });

  it("redacts assignment values but keeps the key name", () => {
    expect(redactSecrets("PASSWORD=hunter2hunter2").text).toBe(`PASSWORD=${REDACTED}`);
    expect(redactSecrets('{"api_key": "abcdefgh12345"}').text).toBe(`{"api_key": "${REDACTED}"}`);
    expect(redactSecrets("token: abcdefgh").text).toBe(`token: ${REDACTED}`);
    const dsn = redactSecrets("DB_DSN=postgres://app:hunter2@db.internal/app");
    expect(dsn.text).toBe(`DB_DSN=${REDACTED}`);
    expectNoSecret(dsn, "hunter2");
  });
});

describe("redactSecrets: edge cases", () => {
  it("leaves plain text and empty input untouched", () => {
    expect(redactSecrets("nothing to see here")).toEqual({
      text: "nothing to see here",
      redactions: 0,
    });
    expect(redactSecrets("")).toEqual({ text: "", redactions: 0 });
  });

  it("is idempotent on text", () => {
    const input =
      "Authorization: Bearer abcdefgh12345 https://user:s3cret@example.com PASSWORD=hunter2hunter2";
    const once = redactSecrets(input, { secrets: ["hunter2hunter2"] }).text;
    expect(redactSecrets(once, { secrets: ["hunter2hunter2"] }).text).toBe(once);
  });
});

describe("redactExcerpt", () => {
  it("returns short text unchanged", () => {
    expect(redactExcerpt("short", 10)).toEqual({ text: "short", redactions: 0 });
  });

  it("bounds to maxLength code points with a marker", () => {
    expect(redactExcerpt("abcdefghij", 5).text).toBe("abcd…");
    expect(redactExcerpt("abcdefghij", 1).text).toBe("…");
    expect(redactExcerpt("abcdefghij", 0).text).toBe("");
  });

  it("never splits a multibyte code point", () => {
    const text = redactExcerpt("😀😀😀😀", 3).text;
    expect(Array.from(text)).toEqual(["😀", "😀", "…"]);
  });

  it("redacts before truncating, so a cut never leaves a secret prefix", () => {
    const result = redactExcerpt("https://user:supersecret@example.com", 20);
    expect(result.text).toBe("https://[REDACTED]@…");
    expect(result.text).not.toContain("supers");
  });

  it("applies literal secrets before bounding", () => {
    const result = redactExcerpt(`${"a".repeat(40)} hunter2hunter2`, 30, {
      secrets: ["hunter2hunter2"],
    });
    expectNoSecret(result, "hunter2hunter2");
    expect(result.text.length).toBe(30);
  });
});
