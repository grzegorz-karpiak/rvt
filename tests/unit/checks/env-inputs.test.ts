import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_INPUT_FILE_BYTES,
  parseComposeEnvKeys,
  parseEnvExampleNames,
  readComposeEnvKeys,
  readEnvExampleNames,
} from "../../../src/checks/env/inputs.js";

const SENTINEL = "s3cr3t-Value-Do-Not-Leak";

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-env-inputs-"));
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
});

describe("parseEnvExampleNames", () => {
  it("keeps names only and tolerates comments, export, duplicates and junk lines", () => {
    const content = [
      "# comment",
      "",
      `API_URL=${SENTINEL}`,
      'DATABASE_URL="postgres://user:pass@host/db"',
      "export NODE_ENV=production",
      "API_URL=duplicate",
      "not a variable line",
      "  PORT =3000",
    ].join("\n");

    const names = parseEnvExampleNames(content);

    expect(names).toEqual(["API_URL", "DATABASE_URL", "NODE_ENV", "PORT"]);
    expect(JSON.stringify(names)).not.toContain(SENTINEL);
  });
});

describe("readEnvExampleNames", () => {
  it("reads .env.example at the root and reports a missing file", async () => {
    const root = await tempProject({ ".env.example": "API_URL=x\n" });

    expect(await readEnvExampleNames(root)).toEqual({ present: true, names: ["API_URL"] });
    expect(await readEnvExampleNames(path.join(root, "missing"))).toEqual({
      present: false,
      names: [],
    });
  });
});

describe("parseComposeEnvKeys", () => {
  const compose = [
    "services:",
    "  web:",
    "    environment:",
    `      API_URL: ${SENTINEL}`,
    "      PORT: 3000",
    "    env_file:",
    "      - .env",
    "      - path: config/.env.local",
    "  worker:",
    "    environment:",
    `      - API_TOKEN=${SENTINEL}`,
    "      - DEBUG",
    "      - 42",
    "    env_file: .env.worker",
  ].join("\n");

  it("collects map and list keys with lines, plus env_file names only", () => {
    const parsed = parseComposeEnvKeys(compose, "docker-compose.yml");

    expect(parsed.keys).toEqual([
      { service: "web", key: "API_URL", composeFile: "docker-compose.yml", line: 4 },
      { service: "web", key: "PORT", composeFile: "docker-compose.yml", line: 5 },
      { service: "worker", key: "API_TOKEN", composeFile: "docker-compose.yml", line: 11 },
      { service: "worker", key: "DEBUG", composeFile: "docker-compose.yml", line: 12 },
      { service: "worker", key: "42", composeFile: "docker-compose.yml", line: 13 },
    ]);
    expect(parsed.envFiles).toEqual([
      { service: "web", file: ".env", composeFile: "docker-compose.yml", line: 7 },
      { service: "web", file: ".env.local", composeFile: "docker-compose.yml", line: 8 },
      { service: "worker", file: ".env.worker", composeFile: "docker-compose.yml", line: 14 },
    ]);
    expect(parsed.notes).toEqual([]);
    expect(JSON.stringify(parsed)).not.toContain(SENTINEL);
  });

  it("handles flow maps and reports invalid YAML without quoting it", () => {
    const flow = parseComposeEnvKeys(
      "services:\n  web:\n    environment: { A: 1, B: 2 }\n",
      "compose.yaml",
    );
    expect(flow.keys.map((entry) => entry.key)).toEqual(["A", "B"]);

    const broken = parseComposeEnvKeys(
      `services:\n  web:\n    environment: [${SENTINEL}\n`,
      "compose.yaml",
    );
    expect(broken.keys).toEqual([]);
    expect(broken.notes).toEqual(["compose.yaml: invalid YAML (line 4)"]);
    expect(JSON.stringify(broken)).not.toContain(SENTINEL);
  });
});

describe("readComposeEnvKeys", () => {
  it("deduplicates, sorts and notes oversized files", async () => {
    const root = await tempProject({
      "compose.yaml":
        "services:\n  b:\n    environment: [ZED, ALPHA]\n  a:\n    environment: [ZED]\n",
      "compose.huge.yaml": `#${"a".repeat(MAX_INPUT_FILE_BYTES)}\n`,
    });

    const result = await readComposeEnvKeys(root, ["compose.yaml", "compose.huge.yaml"]);

    expect(result.keys.map((entry) => `${entry.service}:${entry.key}`)).toEqual([
      "a:ZED",
      "b:ALPHA",
      "b:ZED",
    ]);
    expect(result.notes).toEqual([
      `compose.huge.yaml exceeds the ${MAX_INPUT_FILE_BYTES} byte input limit`,
    ]);
  });
});
