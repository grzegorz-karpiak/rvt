import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Value } from "@sinclair/typebox/value";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type StackModel, StackModelSchema } from "../../src/core/stack/model.js";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bin = path.join(repoRoot, "bin", "rvt.js");
const fixtures = path.join(repoRoot, "fixtures");
const monorepo = path.join(fixtures, "monorepo-pnpm");
const ambiguous = path.join(fixtures, "ambiguous-lockfiles");
const notAProject = path.join(fixtures, "not-a-project");

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(args: string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: repoRoot,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      exitCode: typeof failure.code === "number" ? failure.code : -1,
    };
  }
}

function parseStack(stdout: string): StackModel {
  // Throws when stdout holds anything but the document, which is the purity check.
  const parsed: unknown = JSON.parse(stdout);
  expect(Value.Check(StackModelSchema, parsed)).toBe(true);
  return parsed as StackModel;
}

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "rvt-stack-"));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("rvt stack", () => {
  it("renders a terminal summary with frameworks and evidence", async () => {
    const result = await run(["stack", "--root", monorepo, "--color", "never"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("RVT ");
    expect(result.stdout).toContain(`root=${monorepo}`);
    expect(result.stdout).toContain("pnpm");
    expect(result.stdout).toContain("Next.js");
    expect(result.stdout).toContain("NestJS");
    expect(result.stdout).toContain("@monorepo/shared");
    expect(result.stdout).toContain("apps/web/package.json");
    expect(result.stdout).toContain("apps/api/package.json");
    expect(result.stdout).toContain(".github/workflows/ci.yml");
    expect(result.stdout).not.toContain("node_modules");
    expect(result.stdout.endsWith("\n")).toBe(true);
  });

  it("emits exactly one JSON document that satisfies StackModelSchema", async () => {
    const result = await run(["stack", "--root", monorepo, "--format", "json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");

    const stack = parseStack(result.stdout);
    expect(stack.root).toBe(monorepo);
    expect(stack.packageManagers.map((manager) => manager.name)).toContain("pnpm");
    expect(stack.applications.map((application) => application.id)).toEqual([
      "apps/api",
      "apps/web",
    ]);
    expect(stack.infrastructure.dockerfiles).toContain("Dockerfile");
  });

  it("feeds the richer stack into rvt check", async () => {
    const result = await run(["check", "--root", monorepo, "--format", "json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");

    const envelope = JSON.parse(result.stdout) as { stack: StackModel };
    expect(envelope.stack.applications.map((application) => application.id)).toEqual([
      "apps/api",
      "apps/web",
    ]);
    expect(envelope.stack.workspaces.map((workspace) => workspace.id)).toContain("packages/shared");
    expect(envelope.stack.infrastructure.githubWorkflows).toContain(".github/workflows/ci.yml");
  });

  it("is deterministic and ignores node_modules by default", async () => {
    const plain = await run(["stack", "--root", monorepo, "--format", "json"]);
    const explicit = await run([
      "stack",
      "--root",
      monorepo,
      "--format",
      "json",
      "--ignore",
      "node_modules",
    ]);
    expect(explicit.exitCode).toBe(0);
    expect(explicit.stdout).toBe(plain.stdout);
  });

  it("prunes directories named by --ignore", async () => {
    const result = await run(["stack", "--root", monorepo, "--format", "json", "--ignore", "apps"]);
    expect(result.exitCode).toBe(0);

    const stack = parseStack(result.stdout);
    expect(stack.workspaces.map((workspace) => workspace.id)).toEqual([".", "packages/shared"]);
    expect(stack.applications).toEqual([]);
  });

  it("reports package-manager ambiguity instead of picking one", async () => {
    const result = await run(["stack", "--root", ambiguous, "--format", "json"]);
    expect(result.exitCode).toBe(0);

    const stack = parseStack(result.stdout);
    expect(stack.packageManagers.map((manager) => manager.name)).toEqual(["npm", "pnpm"]);
    expect(stack.ambiguity).toHaveLength(1);
    expect(stack.ambiguity[0]).toMatchObject({
      kind: "package-manager",
      candidates: ["npm", "pnpm"],
    });
  });

  it("shows ambiguity with its resolution hint in the terminal report", async () => {
    const result = await run(["stack", "--root", ambiguous, "--color", "never"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Ambiguity");
    expect(result.stdout).toContain("Conflicting package-manager signals");
    expect(result.stdout).toContain("candidates: npm, pnpm");
  });

  it.each([
    ["next-app", "next", "next.config.mjs"],
    ["nest-api", "nestjs", "nest-cli.json"],
    ["vue-vite", "vite", "vite.config.ts"],
    ["fastify-service", "fastify", "package.json"],
    ["express-service", "express", "package.json"],
  ])("detects %s with evidence from %s", async (fixture, framework, evidencePath) => {
    const result = await run(["stack", "--root", path.join(fixtures, fixture), "--format", "json"]);
    expect(result.exitCode).toBe(0);

    const stack = parseStack(result.stdout);
    const detected = stack.applications
      .flatMap((application) => application.frameworks)
      .find((item) => item.name === framework);
    expect(detected).toBeDefined();
    expect(detected?.evidence.map((item) => item.path)).toContain(evidencePath);
  });

  it("exits 2 with guidance when the project is unsupported", async () => {
    const result = await run(["stack", "--root", notAProject]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("not a JavaScript or TypeScript project");
  });

  it("exits 2 with guidance when the root does not exist", async () => {
    const result = await run(["stack", "--root", path.join(fixtures, "missing")]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("does not exist");
  });

  it("refuses --format sarif instead of falling back to the terminal report", async () => {
    const result = await run(["stack", "--root", monorepo, "--format", "sarif"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--format sarif is not available yet");
  });

  it.each([["/absolute"], ["../escape"]])(
    "rejects the invalid --ignore pattern %s",
    async (pattern) => {
      const result = await run(["stack", "--root", monorepo, "--ignore", pattern]);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Invalid --ignore pattern");
    },
  );

  it("writes --output atomically, keeps stdout empty and names the file on stderr", async () => {
    const target = path.join(tmpDir, "stack.json");
    const result = await run(["stack", "--root", monorepo, "--format", "json", "--output", target]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(target);

    parseStack(await readFile(target, "utf8"));

    const leftovers = (await readdir(tmpDir)).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("colors the terminal report only when asked to", async () => {
    const always = await run(["stack", "--root", monorepo, "--color", "always"]);
    const never = await run(["stack", "--root", monorepo, "--color", "never"]);
    expect(always.stdout).toContain("\u001b[");
    expect(never.stdout).not.toContain("\u001b[");
  });

  it("never colors machine output", async () => {
    const result = await run([
      "stack",
      "--root",
      monorepo,
      "--format",
      "json",
      "--color",
      "always",
    ]);
    expect(result.stdout).not.toContain("\u001b[");
  });

  it("resolves shared options the same way before and after the command", async () => {
    const before = await run(["--root", monorepo, "--format", "json", "stack"]);
    const after = await run(["stack", "--root", monorepo, "--format", "json"]);
    expect(before.exitCode).toBe(0);
    expect(after.exitCode).toBe(0);
    expect(before.stdout).toBe(after.stdout);
  });
});
