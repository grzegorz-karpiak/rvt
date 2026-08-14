import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { detectApplications, type FrameworkDetection } from "../../src/core/stack/frameworks.js";
import type { ApplicationNode } from "../../src/core/stack/model.js";
import { discoverWorkspaces } from "../../src/core/stack/workspaces.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = path.join(repoRoot, "fixtures");

const tempDirs: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-frameworks-"));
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

const json = (value: unknown): string => JSON.stringify(value, null, 2);

async function detectionOf(root: string): Promise<FrameworkDetection> {
  const workspaceDiscovery = await discoverWorkspaces(root);
  return detectApplications(root, workspaceDiscovery.workspaces);
}

function appOf(detection: FrameworkDetection, id: string): ApplicationNode | undefined {
  return detection.applications.find((application) => application.id === id);
}

function namesOf(application: ApplicationNode | undefined): string[] {
  return application?.frameworks.map((framework) => framework.name) ?? [];
}

function evidencePaths(application: ApplicationNode | undefined): string[] {
  return (
    application?.frameworks.flatMap((framework) =>
      framework.evidence.map((item) => `${item.path}:${item.kind}`),
    ) ?? []
  );
}

describe("detectApplications on framework fixtures", () => {
  it("detects Next.js and its implied React from dependencies and config", async () => {
    const detection = await detectionOf(path.join(fixtures, "next-app"));
    const application = appOf(detection, ".");

    expect(namesOf(application)).toEqual(["next", "react"]);
    expect(application?.runtime).toBe("browser");
    expect(evidencePaths(application)).toEqual(
      expect.arrayContaining([
        "next.config.mjs:config-file",
        "package.json:manifest-dependency",
      ]),
    );
    expect(detection.ambiguity).toEqual([]);
  });

  it("detects NestJS from nest-cli.json and its dependency", async () => {
    const detection = await detectionOf(path.join(fixtures, "nest-api"));
    const application = appOf(detection, ".");

    expect(namesOf(application)).toEqual(["nestjs"]);
    expect(application?.runtime).toBe("node");
    expect(evidencePaths(application)).toEqual(
      expect.arrayContaining(["nest-cli.json:config-file", "package.json:manifest-dependency"]),
    );
  });

  it("detects Vue and Vite in one application", async () => {
    const detection = await detectionOf(path.join(fixtures, "vue-vite"));
    const application = appOf(detection, ".");

    expect(namesOf(application)).toEqual(["vite", "vue"]);
    expect(application?.runtime).toBe("browser");
    expect(evidencePaths(application)).toContain("vite.config.ts:config-file");
  });

  it("detects Fastify and Express services", async () => {
    const fastify = await detectionOf(path.join(fixtures, "fastify-service"));
    const express = await detectionOf(path.join(fixtures, "express-service"));

    expect(namesOf(appOf(fastify, "."))).toEqual(["fastify"]);
    expect(appOf(fastify, ".")?.runtime).toBe("node");
    expect(namesOf(appOf(express, "."))).toEqual(["express"]);
    expect(appOf(express, ".")?.runtime).toBe("node");
  });

  it("detects a framework from a config file alone", async () => {
    const root = await project({
      "package.json": json({ name: "config-only", private: true }),
      "next.config.mjs": "export default {};\n",
    });
    const detection = await detectionOf(root);
    const application = appOf(detection, ".");

    expect(namesOf(application)).toEqual(["next"]);
    expect(evidencePaths(application)).toEqual(["next.config.mjs:config-file"]);
  });
});

describe("detectApplications on fixtures/monorepo-pnpm", () => {
  it("marks workspaces as applications or libraries", async () => {
    const detection = await detectionOf(path.join(fixtures, "monorepo-pnpm"));

    expect(detection.applications.map((application) => application.id)).toEqual([
      "apps/api",
      "apps/web",
    ]);
    expect(namesOf(appOf(detection, "apps/web"))).toEqual(["next", "react"]);
    expect(namesOf(appOf(detection, "apps/api"))).toEqual(["nestjs"]);

    const kinds = new Map(detection.workspaces.map((workspace) => [workspace.id, workspace.kind]));
    expect(kinds.get(".")).toBe("root");
    expect(kinds.get("apps/web")).toBe("application");
    expect(kinds.get("apps/api")).toBe("application");
    expect(kinds.get("packages/shared")).toBe("library");
  });
});

describe("detectApplications conflicts", () => {
  it("reports a mixed node/browser runtime instead of guessing", async () => {
    const root = await project({
      "package.json": json({
        name: "mixed",
        private: true,
        dependencies: { next: "16.0.0", fastify: "5.0.0" },
      }),
    });
    const detection = await detectionOf(root);

    expect(appOf(detection, ".")?.runtime).toBe("unknown");
    expect(detection.ambiguity.map((item) => item.kind)).toEqual(["framework-runtime"]);
  });

  it("reports React and Vue together as ambiguity", async () => {
    const root = await project({
      "package.json": json({
        name: "conflict",
        private: true,
        dependencies: { react: "19.0.0", vue: "3.5.0" },
      }),
    });
    const detection = await detectionOf(root);

    expect(detection.ambiguity).toEqual([
      {
        kind: "framework-conflict",
        message: "Both React and Vue are declared in package.json; keep one UI framework.",
        candidates: ["react", "vue"],
      },
    ]);
  });
});
