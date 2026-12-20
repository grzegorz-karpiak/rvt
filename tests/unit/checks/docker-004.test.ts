import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { docker004HealthcheckRule } from "../../../src/checks/docker/docker-004-healthcheck.js";
import { getRule, listRuleSummaries } from "../../../src/core/registry/registry.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const packageJson = JSON.stringify({ name: "docker-004-fixture", private: true });

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-docker004-"));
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
  return docker004HealthcheckRule.run({ root: detection.stack.root, stack: detection.stack });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("RVT-DOCKER-004", () => {
  it("reports a curl healthcheck the final stage never provides", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim AS build",
        "RUN apt-get update && apt-get install -y curl",
        "FROM debian:bookworm-slim",
        "WORKDIR /app",
        "COPY --from=build /app /app",
        "HEALTHCHECK --interval=30s CMD curl -f http://localhost:3000/ || exit 1",
        'CMD ["node", "index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]).toMatchObject({
      ruleId: "RVT-DOCKER-004",
      severity: "high",
      category: "docker",
      location: { file: "Dockerfile", line: 6 },
    });
    expect(outcome.findings[0]?.evidence).toMatchObject({
      dockerfile: "Dockerfile",
      binary: "curl",
      baseImage: "debian:bookworm-slim",
      installedPackages: "none",
      copiedPaths: "/app (from build)",
    });
    expect(outcome.findings[0]?.message).toContain("inspected 0 package installs, 1 copies");
    expect(Value.Check(FindingSchema, outcome.findings[0])).toBe(true);
  });

  it("reports nothing when the final stage installs curl", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim",
        "RUN apt-get update && apt-get install -y --no-install-recommends curl",
        "HEALTHCHECK CMD curl -f http://localhost:3000/",
        'CMD ["node", "index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(0);
  });

  it("reports nothing when the final stage copies curl from a builder", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim AS build",
        "RUN apt-get update && apt-get install -y curl",
        "FROM debian:bookworm-slim",
        "COPY --from=build /usr/bin/curl /usr/local/bin/curl",
        "HEALTHCHECK CMD curl -f http://localhost:3000/",
        'CMD ["node", "index.js"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(0);
  });

  it("never fires for a distroless base", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM gcr.io/distroless/base-debian12",
        'HEALTHCHECK CMD ["curl", "-f", "http://localhost:3000/"]',
        'CMD ["/app/server"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(0);
  });

  it("never fires for scratch or an unknown base", async () => {
    for (const base of ["scratch", "ghcr.io/acme/weird:1", "node:22"]) {
      const root = await tempProject({
        "package.json": packageJson,
        Dockerfile: [`FROM ${base}`, "HEALTHCHECK CMD curl -f http://localhost:3000/"].join("\n"),
      });

      const outcome = await runOn(root);

      expect(outcome.findings, base).toHaveLength(0);
    }
  });

  it("knows what Alpine's BusyBox provides", async () => {
    const wget = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM alpine:3.20",
        "HEALTHCHECK CMD wget -q -O- http://localhost:3000/ || exit 1",
      ].join("\n"),
    });
    const curl = await tempProject({
      "package.json": packageJson,
      Dockerfile: ["FROM alpine:3.20", "HEALTHCHECK CMD curl -f http://localhost:3000/"].join("\n"),
    });

    expect((await runOn(wget)).findings).toHaveLength(0);
    expect((await runOn(curl)).findings).toHaveLength(1);
  });

  it("resolves a FROM stage alias to the real base image", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim AS base",
        "FROM base AS final",
        "HEALTHCHECK CMD curl -f http://localhost:3000/",
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({ baseImage: "debian:bookworm-slim" });
  });

  it("reports nothing for HEALTHCHECK NONE or a healthcheck only in a builder stage", async () => {
    const none = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim",
        "HEALTHCHECK NONE",
        'CMD ["node", "index.js"]',
      ].join("\n"),
    });
    const builder = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM debian:bookworm-slim AS build",
        "HEALTHCHECK CMD curl -f http://localhost:3000/",
        "FROM debian:bookworm-slim",
        'CMD ["node", "index.js"]',
      ].join("\n"),
    });

    expect((await runOn(none)).findings).toHaveLength(0);
    expect((await runOn(builder)).findings).toHaveLength(0);
  });

  it("understands the CMD-SHELL exec form", async () => {
    const root = await tempProject({
      "package.json": packageJson,
      Dockerfile: [
        "FROM ubuntu:24.04",
        'HEALTHCHECK CMD ["CMD-SHELL", "wget -q -O- http://localhost:3000/ || exit 1"]',
      ].join("\n"),
    });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.evidence).toMatchObject({
      binary: "wget",
      baseImage: "ubuntu:24.04",
    });
  });

  it("is not applicable without a Dockerfile", async () => {
    const root = await tempProject({ "package.json": packageJson });

    const outcome = await runOn(root);

    expect(outcome.findings).toHaveLength(0);
    expect(outcome.notApplicable).toBe("no Dockerfile detected");
  });

  it("is registered with its documentation path", () => {
    expect(getRule("RVT-DOCKER-004")).toBe(docker004HealthcheckRule);
    expect(
      listRuleSummaries().find((summary) => summary.id === "RVT-DOCKER-004")?.documentationPath,
    ).toBe("docs/rules/RVT-DOCKER-004.md");
  });
});
