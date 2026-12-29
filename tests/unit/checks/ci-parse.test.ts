import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_WORKFLOW_BYTES, parseWorkflows } from "../../../src/checks/ci/parse-workflows.js";

const FIXTURE = path.join(import.meta.dirname, "../../../fixtures/github-workflows");

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function tempWorkflowRoot(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-ci-parse-"));
  tempRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

describe("parseWorkflows", () => {
  it("parses every valid fixture workflow in stable path order", async () => {
    const model = await parseWorkflows(FIXTURE);

    expect(model.workflows.map((workflow) => workflow.file)).toEqual([
      ".github/workflows/actionlint-errors.yml",
      ".github/workflows/ci.yml",
      ".github/workflows/dynamic.yml",
      ".github/workflows/missing-script.yml",
      ".github/workflows/node-version.yml",
      ".github/workflows/workspace.yml",
    ]);
    expect(model.workflows[1]?.jobs.map((job) => job.id)).toEqual(["build"]);
    expect(model.workflows[1]?.jobs[0]?.steps.map((step) => step.index)).toEqual([1, 2, 3, 4]);
    expect(model.workflows[1]?.jobs[0]?.steps[0]?.uses).toBe("actions/checkout@v4");
    expect(model.workflows[1]?.jobs[0]?.steps[3]?.run).toBe("npm test");
  });

  it("records invalid YAML as a bounded note instead of throwing", async () => {
    const model = await parseWorkflows(FIXTURE);

    expect(model.notes).toHaveLength(1);
    expect(model.notes[0]?.file).toBe(".github/workflows/invalid.yml");
    expect(model.notes[0]?.line).toBeGreaterThan(0);
    expect(model.notes[0]?.message.length).toBeLessThanOrEqual(300);
  });

  it("reads setup-node versions and matrix values, marking expressions dynamic", async () => {
    const model = await parseWorkflows(FIXTURE);
    const file = model.workflows.find(
      (workflow) => workflow.file === ".github/workflows/node-version.yml",
    );
    const old = file?.jobs.find((job) => job.id === "old");
    const matrix = file?.jobs.find((job) => job.id === "matrix-matching");

    expect(old?.nodeVersions).toEqual([
      { value: "22", kind: "node-version", dynamic: false, line: expect.any(Number) },
    ]);
    expect(
      matrix?.nodeVersions.map((source) => [source.value, source.kind, source.dynamic]),
    ).toEqual([
      ["24", "matrix", false],
      ["26", "matrix", false],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: ${{ }} is GitHub Actions syntax, not a JS template placeholder
      ["${{ matrix.node-version }}", "node-version", true],
    ]);
  });

  it("keeps dynamic scripts as data and never interpolates them", async () => {
    const model = await parseWorkflows(FIXTURE);
    const file = model.workflows.find(
      (workflow) => workflow.file === ".github/workflows/dynamic.yml",
    );

    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${{ }} is GitHub Actions syntax, not a JS template placeholder
    expect(file?.jobs[0]?.steps[0]?.run).toBe("pnpm run ${{ matrix.script }}");
  });

  it("resolves job and workflow working directories", async () => {
    const model = await parseWorkflows(FIXTURE);
    const workspace = model.workflows.find(
      (workflow) => workflow.file === ".github/workflows/workspace.yml",
    );

    expect(workspace?.jobs[0]?.workingDirectory).toBe("apps/web");
  });

  it("keeps 1-based step lines", async () => {
    const model = await parseWorkflows(FIXTURE);
    const file = model.workflows.find(
      (workflow) => workflow.file === ".github/workflows/missing-script.yml",
    );

    expect(file?.jobs[0]?.steps[2]?.run).toBe("npm run does-not-exist");
    expect(file?.jobs[0]?.steps[2]?.line).toBe(9);
  });

  it("skips an oversized workflow with a note", async () => {
    const root = await tempWorkflowRoot({
      ".github/workflows/huge.yml": `name: huge\n# ${"x".repeat(MAX_WORKFLOW_BYTES)}`,
    });

    const model = await parseWorkflows(root);

    expect(model.workflows).toEqual([]);
    expect(model.notes[0]?.message).toContain("inspection limit");
  });

  it("records a workflow that is not a mapping", async () => {
    const root = await tempWorkflowRoot({ ".github/workflows/list.yml": "- one\n- two\n" });

    const model = await parseWorkflows(root);

    expect(model.workflows).toEqual([]);
    expect(model.notes[0]?.message).toBe("workflow is not a YAML mapping");
  });
});
