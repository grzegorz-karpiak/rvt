import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { compose003ReferencesRule } from "../../../src/checks/compose/compose-003-references.js";
import { getRule, listRuleSummaries } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const packageJson = JSON.stringify({ name: "compose-003-fixture", private: true });

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-compose003-"));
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
  return compose003ReferencesRule.run({ root: detection.stack.root, stack: detection.stack });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-DOCKER-003", () => {
  it("reports a missing build context directory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ./apps/web",
        "      dockerfile: Dockerfile",
        "    ports:",
        '      - "3000:3000"',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    const finding = outcome.findings[0];
    expect(finding).toMatchObject({
      ruleId: "RVT-DOCKER-003",
      severity: "high",
      category: "docker",
      location: { file: "docker-compose.yml", line: 4 },
    });
    expect(finding?.evidence).toEqual({
      composeFile: "docker-compose.yml",
      service: "web",
      reference: "build.context: ./apps/web",
      expectedPath: "apps/web",
      exists: false,
    });
    expect(finding?.message).toContain('"web"');
    expect(finding?.message).toContain("./apps/web");
    expect(Value.Check(FindingSchema, finding)).toBe(true);
  });

  it("reports an explicit Dockerfile missing from an existing context", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "apps/web/package.json": JSON.stringify({ name: "web" }),
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ./apps/web",
        "      dockerfile: Dockerfile.dev",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      reference: "build.dockerfile: Dockerfile.dev",
      expectedPath: "apps/web/Dockerfile.dev",
      exists: false,
    });
    expect(outcome.findings[0]?.message).toContain("apps/web/Dockerfile.dev");
  });

  it("reports the default Dockerfile of a shorthand build context", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": ["services:", "  web:", "    build: ."].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      reference: "build.dockerfile: Dockerfile",
      expectedPath: "Dockerfile",
    });
    expect(outcome.findings[0]?.location).toEqual({ file: "docker-compose.yml", line: 3 });
  });

  it("does not cascade a Dockerfile finding behind a missing context", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ./missing",
        "      dockerfile: Dockerfile.prod",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      reference: "build.context: ./missing",
    });
  });

  it("reports a context path that exists but is not a directory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      app: "not a directory",
      "docker-compose.yml": ["services:", "  web:", "    build: ./app"].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      reference: "build.context: ./app",
      expectedPath: "app",
      exists: false,
    });
  });

  it("reports depends_on entries that name an undefined service", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    depends_on:",
        "      - db",
        "      - cache",
        "  db: {}",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toEqual({
      composeFile: "docker-compose.yml",
      service: "web",
      reference: "depends_on: cache",
      expectedPath: "cache",
      exists: false,
    });
    expect(outcome.findings[0]?.location).toEqual({ file: "docker-compose.yml", line: 2 });
  });

  it("accepts a depends_on service defined in an override file of the same directory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": ["services:", "  db:", "    image: postgres"].join("\n"),
      "docker-compose.override.yml": ["services:", "  web:", "    depends_on: [db, ghost]"].join(
        "\n",
      ),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      composeFile: "docker-compose.override.yml",
      reference: "depends_on: ghost",
    });
  });

  it("reports a missing env_file path", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": ["services:", "  web:", "    env_file:", "      - .env.missing"].join(
        "\n",
      ),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      reference: "env_file: .env.missing",
      expectedPath: ".env.missing",
      exists: false,
    });
  });

  it("never opens an existing env_file", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      ".env": "SENTINEL_SECRET=planted-value",
      "docker-compose.yml": ["services:", "  web:", "    env_file: .env"].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(JSON.stringify(outcome)).not.toContain("planted-value");
    expect(JSON.stringify(outcome)).not.toContain("SENTINEL_SECRET");
  });

  it("still reports a missing env_file with required:false (documented limit)", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    env_file:",
        "      path: .env.optional",
        "      required: false",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({ expectedPath: ".env.optional" });
  });

  it("produces no finding when every reference exists (control)", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: "FROM node:22\n",
      "app/package.json": JSON.stringify({ name: "app" }),
      "app/Dockerfile": "FROM node:22\n",
      ".env.web": "DB_URL=postgres://localhost/db",
      "docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ./app",
        "      dockerfile: Dockerfile",
        "    depends_on: [db]",
        "    env_file: .env.web",
        "  db:",
        "    image: postgres",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome).toEqual({ findings: [] });
  });

  it("resolves references relative to a Compose file in a subdirectory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "apps/api/package.json": JSON.stringify({ name: "api" }),
      "apps/api/Dockerfile": "FROM node:22\n",
      "env/web.env": "API_URL=http://localhost",
      "deploy/docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ../apps/api",
        "      dockerfile: Dockerfile",
        "    env_file: ../env/web.env",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome).toEqual({ findings: [] });
  });

  it("reports a root-relative path for a broken reference in a subdirectory", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "deploy/docker-compose.yml": [
        "services:",
        "  web:",
        "    build:",
        "      context: ../apps/missing",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      composeFile: "deploy/docker-compose.yml",
      expectedPath: "apps/missing",
    });
  });

  it("notes remote, absolute and root-escaping references instead of reporting them", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": [
        "services:",
        "  api:",
        "    build: /absolute/path",
        "  web:",
        "    build: https://github.com/org/repo.git",
        "  worker:",
        "    build: ../../outside",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toContain("absolute reference");
    expect(outcome.note).toContain("remote reference");
    expect(outcome.note).toContain("escapes the project root");
  });

  it("records invalid YAML as a note, never a finding", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      "docker-compose.yml": "services:\n  web: [\n",
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toEqual([]);
    expect(outcome.note).toMatch(/invalid YAML \(line \d+\)/);
  });

  it("is not applicable without a Compose file", async () => {
    const root = await tempProject({ "package.json": packageJson });

    const outcome = await runOn(root);

    expect(outcome).toEqual({
      findings: [],
      notApplicable: "no Docker Compose file detected",
    });
  });
});

describe("RVT-DOCKER-003 metadata", () => {
  it("is registered with a rule document next to RVT-DOCKER-002", async () => {
    const rule = getRule("RVT-DOCKER-003");

    expect(rule).toBeDefined();
    expect(rule?.category).toBe("docker");
    expect(rule?.defaultSeverity).toBe("high");
    expect(rule?.since).toBe("0.4.0");
    expect(rule?.documentationPath).toBe("docs/rules/RVT-DOCKER-003.md");
    const ids = listRuleSummaries().map((summary) => summary.id);
    expect(ids.indexOf("RVT-DOCKER-003")).toBe(ids.indexOf("RVT-DOCKER-002") + 1);

    const document = await readFile(path.join(repoRoot, rule?.documentationPath ?? ""), "utf8");
    expect(document).toContain("RVT-DOCKER-003");
  });
});
