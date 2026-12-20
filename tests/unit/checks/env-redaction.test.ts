import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env001UndocumentedRule } from "../../../src/checks/env/env-001-undocumented.js";
import { env002ComposeEnvRule } from "../../../src/checks/env/env-002-compose-env.js";
import { assembleReport, type RuleRun } from "../../../src/core/report/assemble.js";
import { detectStack } from "../../../src/core/stack/detect.js";
import { renderJson } from "../../../src/reporters/json.js";
import { renderTerminal } from "../../../src/reporters/terminal.js";

/** Paths opened through fs/promises, recorded by the mock below. */
const openedPaths = vi.hoisted(() => [] as string[]);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      openedPaths.push(String(args[0]));
      return actual.readFile(...args);
    }) as typeof actual.readFile,
  };
});

const SENTINELS = {
  dotenv: "dotenv-Secret-Sentinel",
  example: "example-Secret-Sentinel",
  compose: "compose-Secret-Sentinel",
  source: "source-Secret-Sentinel",
} as const;

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-env-redaction-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  openedPaths.splice(0);
});

describe("environment-contract rules and secrets", () => {
  it("never serializes a value and never opens a .env file", async () => {
    const root = await tempProject({
      "package.json": JSON.stringify({ name: "env-redaction", private: true }),
      ".env": `DOTENV_ONLY=${SENTINELS.dotenv}\n`,
      ".env.local": `LOCAL_ONLY=${SENTINELS.dotenv}\n`,
      ".env.example": `API_URL=${SENTINELS.example}\n`,
      "src/index.ts": [
        "const url = process.env.API_URL;",
        "const missing = process.env.MISSING_URL;",
        `const text = "${SENTINELS.source}";`,
        "export { missing, text, url };",
      ].join("\n"),
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    environment:",
        `      API_TOKEN: ${SENTINELS.compose}`,
        "    env_file: [.env, .env.local]",
      ].join("\n"),
    });
    const detection = await detectStack(root);
    if (!detection.ok) {
      throw new Error(`expected a supported project, got ${detection.code}`);
    }
    const { stack } = detection;

    const runs: RuleRun[] = [];
    for (const rule of [env001UndocumentedRule, env002ComposeEnvRule]) {
      runs.push({ rule, outcome: await rule.run({ root: stack.root, stack }), durationMs: 0 });
    }
    const envelope = assembleReport({
      rvtVersion: "0.1.0",
      root: stack.root,
      stack,
      runs,
      startedAt: "2026-01-01T00:00:00.000Z",
      durationMs: 0,
      profile: "quick",
    });
    const json = renderJson(envelope);
    const terminal = renderTerminal(envelope, { color: false });

    expect(envelope.summary.findings.total).toBe(2);
    for (const sentinel of Object.values(SENTINELS)) {
      expect(json).not.toContain(sentinel);
      expect(terminal).not.toContain(sentinel);
      expect(JSON.stringify(runs)).not.toContain(sentinel);
    }

    const envFilesOpened = new Set(
      openedPaths
        .map((opened) => path.basename(opened))
        .filter((basename) => basename.startsWith(".env")),
    );
    expect(envFilesOpened).toEqual(new Set([".env.example"]));
    expect(openedPaths.some((opened) => opened.endsWith(".env.example"))).toBe(true);
  });
});
