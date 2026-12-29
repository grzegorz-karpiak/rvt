import path from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { ci001ScriptRule, scanRunScript } from "../../../src/checks/ci/ci-001-script.js";
import type { RuleOutcome } from "../../../src/core/registry/types.js";
import { FindingSchema } from "../../../src/core/result/types.js";
import { detectStack } from "../../../src/core/stack/detect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const githubWorkflows = path.join(repoRoot, "fixtures", "github-workflows");
const basicTs = path.join(repoRoot, "fixtures", "basic-ts");

async function runOn(root: string, ignore?: readonly string[]): Promise<RuleOutcome> {
  const detection = await detectStack(root);
  if (!detection.ok) {
    throw new Error(`expected a supported project, got ${detection.code}: ${detection.message}`);
  }
  return ci001ScriptRule.run({
    root: detection.stack.root,
    stack: detection.stack,
    ...(ignore === undefined ? {} : { ignore }),
  });
}

describe("scanRunScript", () => {
  it("recognizes the documented package-manager forms", () => {
    expect(scanRunScript("pnpm run build").invocations).toEqual([
      { manager: "pnpm", script: "build" },
    ]);
    expect(scanRunScript("npm test").invocations).toEqual([{ manager: "npm", script: "test" }]);
    expect(scanRunScript("yarn run lint").invocations).toEqual([
      { manager: "yarn", script: "lint" },
    ]);
    expect(scanRunScript("bun test").invocations).toEqual([{ manager: "bun", script: "test" }]);
  });

  it("splits chained commands and skips environment assignments and flags", () => {
    expect(scanRunScript("CI=1 npm --silent run build && echo done").invocations).toEqual([
      { manager: "npm", script: "build" },
    ]);
    expect(scanRunScript("echo hi | npm run lint; pnpm run test").invocations).toEqual([
      { manager: "npm", script: "lint" },
      { manager: "pnpm", script: "test" },
    ]);
  });

  it("ignores manager built-ins that are not scripts", () => {
    expect(scanRunScript("pnpm install").invocations).toEqual([]);
    expect(scanRunScript("npm ci && yarn add left-pad").invocations).toEqual([]);
  });

  it("notes dynamic and incomplete invocations instead of guessing", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${{ }} is GitHub Actions syntax, not a JS template placeholder
    const dynamic = scanRunScript("pnpm run ${{ matrix.script }}");
    expect(dynamic.invocations).toEqual([]);
    expect(dynamic.notes[0]).toContain("dynamic script");

    const incomplete = scanRunScript("npm run");
    expect(incomplete.invocations).toEqual([]);
    expect(incomplete.notes[0]).toContain("without a script name");
  });
});

describe("RVT-CI-001 on fixtures", () => {
  it("reports a missing root script and a missing workspace script", async () => {
    const outcome = await runOn(githubWorkflows);

    expect(
      outcome.findings.map((finding) => [
        finding.location?.file,
        finding.location?.line,
        finding.evidence?.script,
        finding.evidence?.packageJson,
      ]),
    ).toEqual([
      [".github/workflows/missing-script.yml", 9, "does-not-exist", "package.json"],
      [".github/workflows/workspace.yml", 11, "test", "apps/web/package.json"],
    ]);
    expect(outcome.note).toContain("dynamic script");
  });

  it("keeps every finding valid against the result contract", async () => {
    const outcome = await runOn(githubWorkflows);

    for (const finding of outcome.findings) {
      expect(Value.Check(FindingSchema, finding)).toBe(true);
    }
  });

  it("is not applicable when the project has no workflows", async () => {
    const outcome = await runOn(basicTs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toContain("no GitHub Actions workflows");
  });

  it("honors the ignore union", async () => {
    const outcome = await runOn(githubWorkflows, [".github"]);

    expect(outcome.findings).toEqual([]);
    expect(outcome.notApplicable).toContain("no GitHub Actions workflows");
  });
});
