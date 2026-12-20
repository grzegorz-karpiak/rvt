import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { docker002ArtifactRule } from "../../../src/checks/docker/docker-002-artifact.js";
import { getRule, listRuleSummaries } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const packageJson = JSON.stringify({ name: "docker-002-fixture", private: true });

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-docker002-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

async function runOn(root: string): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return docker002ArtifactRule.run({ root: detection.stack.root, stack: detection.stack });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-DOCKER-002", () => {
  it("reports a runtime artifact the final stage never copies", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22",
        "WORKDIR /app",
        "COPY package.json .",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]).toMatchObject({
      ruleId: "RVT-DOCKER-002",
      severity: "high",
      category: "docker",
      location: { file: "Dockerfile", line: 4 },
    });
    expect(outcome.findings[0]?.evidence).toMatchObject({
      dockerfile: "Dockerfile",
      runtimeCommand: "node dist/index.js",
      missingPaths: "/app/dist/index.js (Dockerfile:4)",
      providedBy: ".",
    });
    expect(outcome.findings[0]?.message).toContain("/app/dist/index.js (Dockerfile:4)");
  });

  it("reports nothing when the final stage copies the artifact from a builder", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22 AS build",
        "WORKDIR /app",
        "RUN npm run build",
        "FROM node:22",
        "WORKDIR /app",
        "COPY --from=build /app/dist ./dist",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBeUndefined();
  });

  it("reports nothing when the final stage generates the artifact", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22",
        "WORKDIR /app",
        "COPY package.json .",
        "RUN npm run build",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("reports nothing when a RUN mentions the artifact directory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22",
        "WORKDIR /app",
        "RUN mkdir -p dist && echo ok > dist/index.js",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("still reports when a RUN only installs packages", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22",
        "WORKDIR /app",
        "RUN apk add --no-cache curl",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.missingPaths).toBe("/app/dist/index.js (Dockerfile:4)");
  });

  it("reports an artifact that exists only in the builder stage", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22 AS build",
        "WORKDIR /app",
        "RUN npm run build",
        "FROM node:22",
        "COPY package.json .",
        'CMD ["node", "dist/index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.location).toMatchObject({ file: "Dockerfile", line: 6 });
  });

  it("combines ENTRYPOINT and CMD like Docker does", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: ["FROM node:22", 'ENTRYPOINT ["node"]', 'CMD ["server.js"]'].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.runtimeCommand).toBe("node server.js");
    expect(outcome.findings[0]?.evidence.missingPaths).toBe("/server.js (Dockerfile:3)");
  });

  it("never treats a bare binary as a path", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: ["FROM node:22", 'CMD ["node", "server"]'].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
  });

  it("scans shell-form commands", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: ["FROM node:22", "CMD node dist/index.js"].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence.missingPaths).toBe("/dist/index.js (Dockerfile:2)");
  });

  it("inspects a Dockerfile built by a Compose service", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": "services:\n  web:\n    build:\n      context: ./app\n",
      "app/Dockerfile": ["FROM node:22", 'CMD ["node", "dist/index.js"]'].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.location).toMatchObject({ file: "app/Dockerfile", line: 2 });
  });

  it("does not apply without a Dockerfile", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "src/index.ts": "server.listen(3000);\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toBe("no Dockerfile detected");
  });

  it("turns a malformed Dockerfile into a note, never a finding", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("Dockerfile:1");
  });

  it("serializes deterministically and produces schema-valid findings", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM node:22",
        "WORKDIR /app",
        'ENTRYPOINT ["node"]',
        'CMD ["dist/index.js", "config/app.json"]',
      ].join("\n"),
    });

    const first = await runOn(root);
    const second = await runOn(root);

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.findings).toHaveLength(1);
    expect(first.findings[0]?.evidence.missingPaths).toBe(
      "/app/dist/index.js (Dockerfile:4), /app/config/app.json (Dockerfile:4)",
    );
    for (const finding of first.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });
});

describe("RVT-DOCKER-002 metadata", () => {
  it("is registered with stable metadata and a real rule document", async () => {
    const rule = getRule("RVT-DOCKER-002");

    expect(rule).toBeDefined();
    expect(listRuleSummaries().map((summary) => summary.id)).toContain("RVT-DOCKER-002");
    expect(rule?.documentationPath).toBe("docs/rules/RVT-DOCKER-002.md");
    const document = await readFile(path.join(repoRoot, rule?.documentationPath ?? ""), "utf8");
    expect(document).toContain("RVT-DOCKER-002");
  });
});
