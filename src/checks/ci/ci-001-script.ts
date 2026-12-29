import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { parseWorkflows, type WorkflowJob, type WorkflowStep } from "./parse-workflows.js";

const RULE_ID = "RVT-CI-001";
const CATEGORY = "ci";
const SEVERITY = "high" as const;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

/** Package manager built-ins are never mistaken for scripts; only these forms are read. */
type ScriptManager = "npm" | "pnpm" | "yarn" | "bun";

/** One package-manager script call found in a `run` script. */
export interface ScriptInvocation {
  manager: ScriptManager;
  script: string;
}

export interface RunScriptScan {
  invocations: ScriptInvocation[];
  /** Dynamic or incomplete calls that cannot be checked statically. */
  notes: string[];
}

export const ci001ScriptRule: RuleDefinition = {
  id: RULE_ID,
  title: "Workflow runs a package script that does not exist",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks package-manager script calls in GitHub Actions workflow steps against the scripts of the nearest package.json.",
  rationale:
    "A workflow step that runs a renamed or deleted script fails only in CI, after the push; the workflow and the manifest are two files that drift silently.",
  detection:
    // biome-ignore lint/suspicious/noTemplateCurlyInString: ${{ }} is GitHub Actions syntax, not a JS template placeholder
    "Parses .github/workflows with the shared ignore policy, splits every run script into simple commands and recognizes npm run/test/start/stop/restart, pnpm run/test, yarn run/test and bun run/test. The effective working directory is step > job default > workflow default > root; the nearest package.json decides. Dynamic `${{ }}` calls are notes.",
  limitations:
    "Only the documented package-manager forms are recognized (a bare `pnpm <script>` or flags before the subcommand are not); `cd` inside a run script is not followed; shell aliases and variables are not expanded; package.json is the nearest one, not the workspace graph.",
  applicability: { files: [".github/workflows"] },
  documentationPath: "docs/rules/RVT-CI-001.md",
  since: "0.5.0",
  status: "active",
  run: inspectWorkflowScripts,
};

async function inspectWorkflowScripts(context: RuleContext): Promise<RuleOutcome> {
  const model = await parseWorkflows(
    context.root,
    context.ignore === undefined ? {} : { ignore: context.ignore },
  );
  if (model.workflows.length === 0 && model.notes.length === 0) {
    return { findings: [], notApplicable: "no GitHub Actions workflows" };
  }

  const findings: Finding[] = [];
  const noteEntries: string[] = model.notes.map(
    (note) => `${note.file}:${note.line}: ${note.message}`,
  );
  const manifests = new Map<string, ManifestLookup>();

  for (const workflow of model.workflows) {
    for (const job of workflow.jobs) {
      for (const step of job.steps) {
        if (step.run === undefined) {
          continue;
        }
        const scan = scanRunScript(step.run);
        for (const note of scan.notes) {
          noteEntries.push(`${workflow.file}:${step.line}: ${note}`);
        }
        const directory = effectiveDirectory(job, step);
        for (const invocation of scan.invocations) {
          const lookup = await nearestManifest(context.root, directory, manifests);
          if (lookup.manifest === undefined) {
            noteEntries.push(
              `${workflow.file}:${step.line}: ${lookup.reason ?? "no package.json found"}`,
            );
            continue;
          }
          if (!hasScript(lookup.manifest.scripts, invocation.script)) {
            findings.push(
              missingScriptFinding(workflow.file, step, invocation, lookup.manifest.file),
            );
          }
        }
      }
    }
  }

  const note = boundedNote(noteEntries);
  return note === undefined ? { findings } : { findings, note };
}

/** Step-level working directory wins over the job's, which already includes the workflow's. */
function effectiveDirectory(job: WorkflowJob, step: WorkflowStep): string {
  return step.workingDirectory ?? job.workingDirectory ?? ".";
}

interface Manifest {
  file: string;
  scripts: Record<string, string>;
}

interface ManifestLookup {
  manifest?: Manifest;
  reason?: string;
}

/**
 * Nearest `package.json` from `directory` up to the root, cached per directory.
 * A directory outside the root is refused, never read.
 */
async function nearestManifest(
  root: string,
  directory: string,
  cache: Map<string, ManifestLookup>,
): Promise<ManifestLookup> {
  const normalized = normalizeDirectory(directory);
  if (normalized === undefined) {
    return { reason: `working-directory "${directory}" escapes the project root` };
  }
  const cached = cache.get(normalized);
  if (cached !== undefined) {
    return cached;
  }

  let current = normalized;
  let lookup: ManifestLookup = { reason: `no package.json above "${directory}"` };
  for (;;) {
    const relative = current === "." ? "package.json" : `${current}/package.json`;
    const absolute = path.join(root, ...relative.split("/"));
    try {
      const text = await readFile(absolute, "utf8");
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) {
        lookup = { reason: `${relative} is not a JSON object` };
      } else {
        lookup = { manifest: { file: relative, scripts: stringRecord(parsed.scripts) } };
      }
      break;
    } catch (error) {
      if (!isNotFound(error)) {
        lookup = { reason: `${relative} could not be read` };
        break;
      }
    }
    if (current === ".") {
      break;
    }
    const parent = path.posix.dirname(current);
    current = parent === "" ? "." : parent;
  }

  cache.set(normalized, lookup);
  return lookup;
}

/** POSIX root-relative directory, "." for the root; undefined when it escapes the root. */
function normalizeDirectory(directory: string): string | undefined {
  if (path.isAbsolute(directory)) {
    return undefined;
  }
  const normalized = path.posix.normalize(directory.replaceAll("\\", "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    return undefined;
  }
  return normalized === "" ? "." : normalized.replace(/\/$/, "");
}

function hasScript(scripts: Record<string, string>, name: string): boolean {
  return Object.hasOwn(scripts, name);
}

function missingScriptFinding(
  file: string,
  step: WorkflowStep,
  invocation: ScriptInvocation,
  manifest: string,
): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Workflow runs a package script that does not exist",
    message: `Workflow "${file}" runs "${invocation.manager} run ${invocation.script}" at step ${step.index}, but ${manifest} defines no "${invocation.script}" script.`,
    location: { file, line: step.line },
    evidence: {
      workflow: file,
      step: step.index,
      manager: invocation.manager,
      script: invocation.script,
      packageJson: manifest,
    },
    recommendation: `Define the "${invocation.script}" script in ${manifest} or fix the workflow command.`,
  };
}

/**
 * Splits a run script into simple commands and extracts the package-manager
 * script calls RVT can verify. Quoting is respected; environment assignments
 * before the command are skipped; a `${{ }}` script name is a note.
 */
export function scanRunScript(run: string): RunScriptScan {
  const invocations: ScriptInvocation[] = [];
  const notes: string[] = [];

  for (const segment of run.split(/\r?\n|&&|\|\||[;|]/)) {
    const tokens = tokenize(segment);
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? "")) {
      index += 1;
    }
    const command = tokens[index];
    if (command === undefined) {
      continue;
    }
    if (command.includes("${{")) {
      notes.push(`dynamic command "${boundedToken(segment)}" is not evaluated`);
      continue;
    }
    const manager = asManager(command);
    if (manager === undefined) {
      continue;
    }

    const rest = tokens.slice(index + 1).filter((token) => !token.startsWith("-"));
    const subcommand = rest[0];
    if (subcommand === undefined) {
      continue;
    }
    const script = subcommand === "run" ? rest[1] : subcommand === "test" ? "test" : undefined;
    if (script === undefined) {
      if (subcommand === "run") {
        notes.push(`"${manager} run" without a script name is not checked`);
      }
      continue;
    }
    if (script.includes("${{")) {
      notes.push(
        `dynamic script "${boundedToken(script)}" in "${manager} ${subcommand}" is not evaluated`,
      );
      continue;
    }
    invocations.push({ manager, script });
  }

  return { invocations, notes };
}

/** Manager of a command token; `npm@10` style versions are tolerated. */
function asManager(token: string): ScriptManager | undefined {
  const name = token.split("@")[0];
  return name === "npm" || name === "pnpm" || name === "yarn" || name === "bun" ? name : undefined;
}

/** Whitespace-separated tokens with surrounding quotes removed. */
function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  const pattern = /"(?:[^"\\]|\\.)*"|'[^']*'|[^\s]+/g;
  for (const match of segment.matchAll(pattern)) {
    const raw = match[0];
    tokens.push(
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
        ? raw.slice(1, -1)
        : raw,
    );
  }
  return tokens;
}

function boundedToken(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function boundedNote(entries: readonly string[]): string | undefined {
  const unique = [...new Set(entries)];
  if (unique.length === 0) {
    return undefined;
  }
  const shown = unique.slice(0, MAX_NOTE_ENTRIES);
  const suffix =
    unique.length > MAX_NOTE_ENTRIES ? `; ${unique.length - MAX_NOTE_ENTRIES} more` : "";
  const text = `${shown.join("; ")}${suffix}`;
  return text.length > MAX_NOTE_LENGTH ? `${text.slice(0, MAX_NOTE_LENGTH - 3)}...` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      record[key] = entry;
    }
  }
  return record;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
