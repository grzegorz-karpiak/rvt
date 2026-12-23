import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const examplePath = path.join(repoRoot, "docs", "ci", "github-actions.yml");
const bin = path.join(repoRoot, "bin", "rvt.js");

interface WorkflowStep {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface Workflow {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

const workflow = parse(readFileSync(examplePath, "utf8")) as Workflow;
const jobs = workflow.jobs ?? {};
const gateSteps = jobs.gate?.steps ?? [];
const uploadSteps = jobs["upload-sarif"]?.steps ?? [];

function allSteps(): WorkflowStep[] {
  return Object.values(jobs).flatMap((job) => job.steps ?? []);
}

function stepsUsing(steps: WorkflowStep[], prefix: string): WorkflowStep[] {
  return steps.filter((step) => step.uses?.startsWith(prefix) === true);
}

function runText(step: WorkflowStep | undefined): string {
  return step?.run ?? "";
}

describe("the documented GitHub Actions gate", () => {
  it("is valid YAML with the gate and the SARIF upload as separate jobs", () => {
    expect(Object.keys(jobs).sort()).toEqual(["gate", "upload-sarif"]);
    expect(jobs["upload-sarif"]?.needs).toBe("gate");
    expect(jobs["upload-sarif"]?.if).toContain("always()");
  });

  it("denies permissions by default and grants write only to the SARIF job", () => {
    expect(workflow.permissions).toEqual({});
    expect(jobs.gate?.permissions).toEqual({ contents: "read" });
    expect(jobs["upload-sarif"]?.permissions).toEqual({
      contents: "read",
      "security-events": "write",
    });
  });

  it("never references secrets", () => {
    const serialized = JSON.stringify(workflow);
    expect(serialized).not.toContain("${{ secrets.");
    expect(serialized).not.toMatch(/"secrets"\s*:/);
  });

  it("never installs candidate dependencies and never caches", () => {
    for (const step of allSteps()) {
      expect(step.run ?? "").not.toMatch(/\b(?:pnpm|npm|yarn|bun)\s+(?:install|i|ci|add)\b/);
      expect(step.with ?? {}).not.toHaveProperty("cache");
      expect(step.uses ?? "").not.toMatch(/^actions\/cache/);
    }
  });

  it("checks the policy out from the base ref and the candidate from the head ref", () => {
    const checkouts = stepsUsing(gateSteps, "actions/checkout");
    expect(checkouts).toHaveLength(2);
    const policy = checkouts.find((step) => step.with?.path === "trusted");
    const candidate = checkouts.find((step) => step.with?.path === "workspace");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax is literal
    expect(policy?.with?.ref).toBe("${{ github.event.pull_request.base.sha }}");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax is literal
    expect(candidate?.with?.ref).toBe("${{ github.event.pull_request.head.sha }}");
    for (const step of checkouts) {
      expect(step.with?.["persist-credentials"]).toBe(false);
    }
  });

  it("places the trusted policy inside the candidate root", () => {
    const run = runText(gateSteps.find((step) => runText(step).includes("workspace/.trusted")));
    const remove = run.indexOf("rm -rf workspace/.trusted");
    const copy = run.indexOf("cp trusted/rvt.config.json workspace/.trusted/rvt.config.json");
    expect(remove).toBeGreaterThanOrEqual(0);
    expect(copy).toBeGreaterThan(remove);
  });

  it("runs RVT against the candidate in safe mode", () => {
    const runs = gateSteps.map(runText).filter((run) => run.includes(" check "));
    expect(runs).toHaveLength(1);
    const run = runs[0] ?? "";
    for (const expected of [
      "--root workspace",
      "--config .trusted/rvt.config.json",
      "--profile ci",
      "--safe-mode",
      "--format sarif",
      "--output rvt.sarif",
    ]) {
      expect(run).toContain(expected);
    }
  });

  it("hands the SARIF report to the upload job through one artifact", () => {
    const upload = stepsUsing(gateSteps, "actions/upload-artifact");
    expect(upload).toHaveLength(1);
    expect(upload[0]?.if).toContain("always()");
    const download = stepsUsing(uploadSteps, "actions/download-artifact");
    expect(download).toHaveLength(1);
    expect(download[0]?.with?.name).toBe(upload[0]?.with?.name);
    const sarif = stepsUsing(uploadSteps, "github/codeql-action/upload-sarif");
    expect(sarif).toHaveLength(1);
    expect(sarif[0]?.with?.sarif_file).toBe(upload[0]?.with?.path);
  });

  it("never checks out or runs anything in the upload job", () => {
    expect(stepsUsing(uploadSteps, "actions/checkout")).toHaveLength(0);
    expect(uploadSteps.some((step) => step.run !== undefined)).toBe(false);
  });

  it("is triggered only by pull_request_target", () => {
    expect(Object.keys(workflow.on ?? {})).toEqual(["pull_request_target"]);
  });

  it("pins every action to a version", () => {
    for (const step of allSteps()) {
      if (step.uses === undefined) continue;
      expect(step.uses).toMatch(/@v\d+/);
    }
  });

  it("uses only RVT flags that exist in the CLI", async () => {
    const run = gateSteps.map(runText).find((text) => text.includes("--safe-mode")) ?? "";
    const command = run.slice(run.indexOf(" check ") + 1);
    const flags = [...command.matchAll(/--[a-z][a-z-]*/g)].map((match) => match[0]);
    expect(flags.length).toBeGreaterThan(0);
    const [rootHelp, checkHelp] = await Promise.all([
      execFileAsync(process.execPath, [bin, "--help"]),
      execFileAsync(process.execPath, [bin, "check", "--help"]),
    ]);
    const help = `${rootHelp.stdout}\n${checkHelp.stdout}`;
    for (const flag of new Set(flags)) {
      expect(help).toContain(flag);
    }
  });
});
