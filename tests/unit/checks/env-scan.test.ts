import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_SCAN_FILE_BYTES,
  scanEnvReferences,
  type EnvScanResult,
} from "../../../src/checks/env/scan-references.js";

const tempDirs: string[] = [];

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rvt-env-scan-"));
  tempDirs.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

function names(result: EnvScanResult): string[] {
  return result.references.map((reference) => reference.name);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("scanEnvReferences", () => {
  it("records dot, bracket, import.meta and optional-chaining forms with 1-based positions", async () => {
    const lines = [
      "const url = process.env.API_URL;",
      'const db = process.env["DATABASE_URL"];',
      "const mode = import.meta.env.VITE_MODE;",
      "const optional = process?.env?.OPTIONAL_NAME;",
      "const key = 'OTHER';",
      "const other = import.meta.env['VITE_BRACKET'];",
    ];
    const root = await tempProject({ "src/index.ts": `${lines.join("\n")}\n` });

    const result = await scanEnvReferences(root);

    expect(result.references.map((reference) => reference.name)).toEqual([
      "API_URL",
      "DATABASE_URL",
      "VITE_MODE",
      "OPTIONAL_NAME",
      "VITE_BRACKET",
    ]);
    const byName = new Map(result.references.map((reference) => [reference.name, reference]));
    expect(byName.get("API_URL")).toEqual({
      name: "API_URL",
      file: "src/index.ts",
      line: 1,
      column: (lines[0] ?? "").indexOf("API_URL") + 1,
      kind: "process.env",
    });
    expect(byName.get("DATABASE_URL")?.line).toBe(2);
    expect(byName.get("VITE_MODE")?.kind).toBe("import.meta.env");
    expect(byName.get("OPTIONAL_NAME")?.line).toBe(4);
    expect(result.dynamic).toEqual([]);
    expect(result.notes).toEqual([]);
  });

  it("reports dynamic accesses as notes and still records nested static references", async () => {
    const root = await tempProject({
      "src/dynamic.ts": [
        "process.env[key];",
        'process.env["PREFIX" + suffix];',
        "process.env[process.env.NESTED];",
        "import.meta.env[name];",
      ].join("\n"),
    });

    const result = await scanEnvReferences(root);

    expect(names(result)).toEqual(["NESTED"]);
    expect(result.dynamic).toEqual([
      { file: "src/dynamic.ts", line: 1 },
      { file: "src/dynamic.ts", line: 2 },
      { file: "src/dynamic.ts", line: 3 },
      { file: "src/dynamic.ts", line: 4 },
    ]);
  });

  it("accepts reserved words as property names and ignores non-global lookalikes", async () => {
    const root = await tempProject({
      "src/edge.ts": [
        "process.env.default;",
        "foo.process.env.NOT_GLOBAL;",
        "// process.env.COMMENTED",
        "const text = 'process.env.IN_STRING';",
        "const tpl = `process.env.IN_TEMPLATE`;",
      ].join("\n"),
    });

    const result = await scanEnvReferences(root);

    expect(names(result)).toEqual(["default"]);
  });

  it("walks only JS/TS sources with the shared ignore policy", async () => {
    const root = await tempProject({
      ".env": "FROM_DOT_ENV=1\n",
      ".env.example": "FROM_EXAMPLE=1\n",
      "package.json": JSON.stringify({ name: "temp", private: true }),
      "src/index.ts": "process.env.KEPT;\n",
      "src/generated/out.ts": "process.env.GENERATED;\n",
      "node_modules/dep/index.js": "process.env.FROM_DEPENDENCY;\n",
      "src/notes.md": "process.env.FROM_MARKDOWN\n",
    });

    const result = await scanEnvReferences(root, { ignore: ["src/generated"] });

    expect(names(result)).toEqual(["KEPT"]);
  });

  it("notes a source file above the scan limit instead of reading it", async () => {
    const root = await tempProject({
      "src/huge.ts": `//${"a".repeat(MAX_SCAN_FILE_BYTES)}\nprocess.env.HIDDEN;\n`,
    });

    const result = await scanEnvReferences(root);

    expect(names(result)).toEqual([]);
    expect(result.notes).toEqual([
      `src/huge.ts exceeds the ${MAX_SCAN_FILE_BYTES} byte scan limit`,
    ]);
  });

  it("is deterministic regardless of directory order", async () => {
    const root = await tempProject({
      "z/last.ts": "process.env.ZED;\n",
      "a/first.ts": "process.env.ALPHA;\nprocess.env.BETA;\n",
    });

    const first = await scanEnvReferences(root);
    const second = await scanEnvReferences(root);

    expect(second).toEqual(first);
    expect(first.references.map((reference) => `${reference.file}:${reference.line}`)).toEqual([
      "a/first.ts:1",
      "a/first.ts:2",
      "z/last.ts:1",
    ]);
  });
});
