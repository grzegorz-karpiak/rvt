import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { docker001PortRule } from "../../../src/checks/docker/docker-001-port.js";
import { scanListenPorts } from "../../../src/checks/docker/listen-ports.js";
import { getRule, listRuleSummaries } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const packageJson = JSON.stringify({ name: "docker-001-fixture", private: true });

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-docker001-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

async function runOn(root: string, ignore?: readonly string[]): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return docker001PortRule.run({
    root: detection.stack.root,
    stack: detection.stack,
    ...(ignore === undefined ? {} : { ignore }),
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("scanListenPorts", () => {
  it("extracts literal, object and const-resolved listen ports", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "src/mixed.ts": [
        "const PORT = 4000;",
        "server.listen(3000);",
        'fastify.listen({ port: 5000, host: "0.0.0.0" });',
        'legacy.listen("6000");',
        "constAlias.listen(PORT);",
      ].join("\n"),
    });

    const scan = await scanListenPorts(root);

    expect(scan.ports.map((entry) => [entry.port, entry.pattern])).toEqual([
      [3000, "listen"],
      [5000, "listen-object"],
      [6000, "listen"],
      [4000, "const-resolved"],
    ]);
    expect(scan.notes).toEqual([]);
  });

  it("treats env-dependent and computed ports as dynamic, never as ports", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "src/dynamic.ts": [
        "server.listen(process.env.PORT);",
        "server.listen(3000 + offset);",
        "server.listen(imported.PORT);",
      ].join("\n"),
    });

    const scan = await scanListenPorts(root);

    expect(scan.ports).toEqual([]);
    expect(scan.dynamic.map((entry) => entry.line)).toEqual([1, 2, 3]);
  });

  it("honors the effective ignore list", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "generated/server.ts": "server.listen(3000);\n",
      "src/index.ts": "server.listen(4000);\n",
    });

    expect((await scanListenPorts(root)).ports.map((entry) => entry.port)).toEqual([3000, 4000]);
    expect(
      (await scanListenPorts(root, { ignore: ["generated"] })).ports.map((e) => e.port),
    ).toEqual([4000]);
  });
});

describe("RVT-DOCKER-001", () => {
  it("reports one finding listing the app and Dockerfile facts", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 8080\n",
      "src/index.ts":
        "const server = { listen: (_port: number) => undefined };\nserver.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]).toMatchObject({
      ruleId: "RVT-DOCKER-001",
      severity: "high",
      category: "docker",
      location: { file: "Dockerfile", line: 2 },
    });
    expect(outcome.findings[0]?.evidence).toMatchObject({
      applicationPorts: "3000 (src/index.ts:2)",
      dockerfilePorts: "8080 (Dockerfile:2)",
    });
    expect(outcome.findings[0]?.message).toContain("Dockerfile exposes 8080 (Dockerfile:2)");
    expect(outcome.findings[0]?.message).toContain("application listens on 3000 (src/index.ts:2)");
  });

  it("reports nothing when app, final stage and Compose agree", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000\n",
      "docker-compose.yml": 'services:\n  web:\n    build: .\n    ports:\n      - "3000:3000"\n',
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBeUndefined();
  });

  it("reports a Compose container-port mismatch for a service that builds", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000\n",
      "docker-compose.yml": 'services:\n  web:\n    build: .\n    ports:\n      - "8080:8080"\n',
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.composePorts).toBe("8080 (docker-compose.yml:5)");
    expect(outcome.findings[0]?.evidence.sources).toContain("compose:docker-compose.yml:web");
  });

  it("ignores Compose services without a build section", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000\n",
      "docker-compose.yml":
        'services:\n  db:\n    image: postgres:17\n    ports:\n      - "5432:5432"\n',
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("compares only the final Dockerfile stage", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22 AS build\nEXPOSE 8080\nFROM node:22\nEXPOSE 3000\n",
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("treats an EXPOSE range as a range", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000-3005\n",
      "src/index.ts": "server.listen(3002);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("keeps a partial disagreement as a note", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000 8080\n",
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("8080 (Dockerfile:2)");
  });

  it("turns a dynamic listen port into a note", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 3000\n",
      "src/index.ts": "server.listen(process.env.PORT);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("dynamic listen port at src/index.ts:1");
  });

  it("does not apply without a Dockerfile or Compose file", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no Dockerfile or Docker Compose file detected");
  });

  it("serializes deterministically and produces schema-valid findings", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\nEXPOSE 8080\n",
      "docker-compose.yml": 'services:\n  web:\n    build: .\n    ports:\n      - "9090:9090"\n',
      "src/index.ts": "server.listen(3000);\n",
    });

    const first = await runOn(root);
    const second = await runOn(root);

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    for (const finding of first.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });
});

describe("RVT-DOCKER-001 metadata", () => {
  it("is registered with stable metadata and a real rule document", async () => {
    const rule = getRule("RVT-DOCKER-001");

    expect(rule).toBeDefined();
    expect(listRuleSummaries().map((summary) => summary.id)).toContain("RVT-DOCKER-001");
    expect(rule?.documentationPath).toBe("docs/rules/RVT-DOCKER-001.md");
    const document = await readFile(path.join(repoRoot, rule?.documentationPath ?? ""), "utf8");
    expect(document).toContain("RVT-DOCKER-001");
  });
});
