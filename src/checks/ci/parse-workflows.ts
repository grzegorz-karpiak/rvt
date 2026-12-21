import { readFile } from "node:fs/promises";
import path from "node:path";
import { isMap, isNode, isScalar, isSeq, type Node, parseDocument, type YAMLMap } from "yaml";
import { discoverInfrastructure } from "../../core/stack/infrastructure.js";

/**
 * GitHub Actions workflow model. Workflows are data: nothing here executes a
 * workflow, an action or a script, and `${{ }}` expressions are never
 * interpolated. Only the fields the CI rules need are modelled.
 */

/** Upper bound on one workflow file; larger files are skipped with a note. */
export const MAX_WORKFLOW_BYTES = 1024 * 1024;

/** Upper bound on inspected workflow files; the rest is reported as a note. */
export const MAX_WORKFLOWS = 200;

/** Characters kept from a YAML error message. */
const MAX_NOTE_LENGTH = 300;

/** Where a job's Node version comes from. */
export interface NodeVersionSource {
  /** Raw value as written: "22", "24.x", ">=20", ".nvmrc", "${{ matrix.node }}". */
  value: string;
  kind: "node-version" | "node-version-file" | "matrix";
  /** True for a `${{ ... }}` expression: reportable as a note, never a finding. */
  dynamic: boolean;
  /** 1-based line of the value. */
  line: number;
}

/** One step of a job, reduced to what the rules inspect. */
export interface WorkflowStep {
  /** 1-based position within the job. */
  index: number;
  name?: string;
  /** Raw `run` script; it is parsed for package-manager calls, never executed. */
  run?: string;
  uses?: string;
  /** Step-level `working-directory`. */
  workingDirectory?: string;
  /** 1-based line of the step's first key. */
  line: number;
}

/** One job with its effective working directory and Node version sources. */
export interface WorkflowJob {
  id: string;
  name?: string;
  /** Job-level `defaults.run.working-directory`, falling back to the workflow's. */
  workingDirectory?: string;
  nodeVersions: NodeVersionSource[];
  steps: WorkflowStep[];
  /** 1-based line of the job. */
  line: number;
}

/** One parsed workflow file; `file` is a POSIX path relative to the root. */
export interface WorkflowFile {
  file: string;
  jobs: WorkflowJob[];
}

/** A bounded, non-fatal observation: invalid YAML, an unreadable file, a skipped value. */
export interface WorkflowNote {
  file: string;
  line: number;
  message: string;
}

export interface WorkflowModel {
  workflows: WorkflowFile[];
  notes: WorkflowNote[];
}

export interface ParseWorkflowsOptions {
  /** Extra root-relative ignore globs; the shared defaults always apply. */
  ignore?: readonly string[];
}

/** True when a value contains a GitHub expression and cannot be evaluated statically. */
export function isDynamicExpression(value: string): boolean {
  return value.includes("${{");
}

/**
 * Discovers and parses `.github/workflows/*.yml|yaml` under `root` with the
 * shared ignore policy. Every file is read as bounded text; invalid YAML
 * becomes a note, never a throw. `.env*` files are never opened because only
 * discovered workflow paths are read.
 */
export async function parseWorkflows(
  root: string,
  options: ParseWorkflowsOptions = {},
): Promise<WorkflowModel> {
  const infrastructure = await discoverInfrastructure(root, {
    ignore: options.ignore ?? [],
  });
  const workflows: WorkflowFile[] = [];
  const notes: WorkflowNote[] = [];

  const files = infrastructure.githubWorkflows.slice(0, MAX_WORKFLOWS);
  if (infrastructure.githubWorkflows.length > MAX_WORKFLOWS) {
    notes.push({
      file: ".github/workflows",
      line: 1,
      message: `only the first ${MAX_WORKFLOWS} workflow files were inspected`,
    });
  }

  for (const file of files) {
    const parsed = await parseWorkflowFile(root, file);
    if (parsed.workflow !== undefined) {
      workflows.push(parsed.workflow);
    }
    notes.push(...parsed.notes);
  }

  return { workflows, notes };
}

interface ParsedWorkflowFile {
  workflow?: WorkflowFile;
  notes: WorkflowNote[];
}

async function parseWorkflowFile(root: string, file: string): Promise<ParsedWorkflowFile> {
  const notes: WorkflowNote[] = [];
  let text: string;
  try {
    text = await readFile(path.join(root, ...file.split("/")), "utf8");
  } catch (error) {
    notes.push({
      file,
      line: 1,
      message: `workflow could not be read: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { notes };
  }

  if (Buffer.byteLength(text, "utf8") > MAX_WORKFLOW_BYTES) {
    notes.push({ file, line: 1, message: "workflow is larger than the inspection limit" });
    return { notes };
  }

  const document = parseDocument(text, { prettyErrors: false });
  if (document.errors.length > 0) {
    const error = document.errors[0];
    notes.push({
      file,
      line: error?.linePos?.[0]?.line ?? 1,
      message: bounded(error?.message ?? "invalid YAML"),
    });
    return { notes };
  }

  if (!isMap(document.contents)) {
    notes.push({ file, line: 1, message: "workflow is not a YAML mapping" });
    return { notes };
  }

  const lineOf = offsetLine(text);
  const workflowWorkingDirectory = readWorkingDirectory(mapGet(document.contents, "defaults"));
  const jobs: WorkflowJob[] = [];
  const jobsNode = mapGet(document.contents, "jobs");
  if (isMap(jobsNode)) {
    for (const pair of jobsNode.items) {
      const id = scalarValue(pair.key);
      if (id === undefined || !isMap(pair.value)) {
        continue;
      }
      jobs.push(readJob(id, pair.value, workflowWorkingDirectory, lineOf));
    }
  }

  return { workflow: { file, jobs }, notes };
}

function readJob(
  id: string,
  node: YAMLMap,
  workflowWorkingDirectory: string | undefined,
  lineOf: (node: Node | undefined) => number,
): WorkflowJob {
  const workingDirectory =
    readWorkingDirectory(mapGet(node, "defaults")) ?? workflowWorkingDirectory;
  const steps: WorkflowStep[] = [];
  const nodeVersions: NodeVersionSource[] = [];

  const stepsNode = mapGet(node, "steps");
  if (isSeq(stepsNode)) {
    let index = 0;
    for (const item of stepsNode.items) {
      if (!isMap(item)) {
        continue;
      }
      index += 1;
      steps.push(readStep(index, item, lineOf));
      nodeVersions.push(...readSetupNodeVersions(item, lineOf));
    }
  }
  nodeVersions.push(...readMatrixVersions(node, lineOf));
  nodeVersions.sort(
    (left, right) =>
      left.line - right.line || compare(left.kind, right.kind) || compare(left.value, right.value),
  );

  const name = scalarValue(mapGet(node, "name"));
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(workingDirectory === undefined ? {} : { workingDirectory }),
    nodeVersions,
    steps,
    line: lineOf(node),
  };
}

function readStep(
  index: number,
  node: YAMLMap,
  lineOf: (node: Node | undefined) => number,
): WorkflowStep {
  const name = scalarValue(mapGet(node, "name"));
  const run = scalarValue(mapGet(node, "run"));
  const uses = scalarValue(mapGet(node, "uses"));
  const workingDirectory = scalarValue(mapGet(node, "working-directory"));
  return {
    index,
    ...(name === undefined ? {} : { name }),
    ...(run === undefined ? {} : { run }),
    ...(uses === undefined ? {} : { uses }),
    ...(workingDirectory === undefined ? {} : { workingDirectory }),
    line: lineOf(node),
  };
}

/** `actions/setup-node` version settings: node-version and node-version-file. */
function readSetupNodeVersions(
  step: YAMLMap,
  lineOf: (node: Node | undefined) => number,
): NodeVersionSource[] {
  const uses = scalarValue(mapGet(step, "uses"));
  if (uses !== "actions/setup-node" && !uses?.startsWith("actions/setup-node@")) {
    return [];
  }

  const sources: NodeVersionSource[] = [];
  const withNode = mapGet(step, "with");
  const versionNode = mapGet(withNode, "node-version");
  const version = scalarValue(versionNode);
  if (version !== undefined) {
    sources.push({
      value: version,
      kind: "node-version",
      dynamic: isDynamicExpression(version),
      line: lineOf(versionNode),
    });
  }
  const fileNode = mapGet(withNode, "node-version-file");
  const file = scalarValue(fileNode);
  if (file !== undefined) {
    sources.push({
      value: file,
      kind: "node-version-file",
      dynamic: isDynamicExpression(file),
      line: lineOf(fileNode),
    });
  }
  return sources;
}

/** `strategy.matrix.node-version` values, including `matrix.include` entries. */
function readMatrixVersions(
  job: YAMLMap,
  lineOf: (node: Node | undefined) => number,
): NodeVersionSource[] {
  const matrix = mapGet(mapGet(job, "strategy"), "matrix");
  if (!isMap(matrix)) {
    return [];
  }

  const sources: NodeVersionSource[] = [];
  collectMatrixValue(mapGet(matrix, "node-version"), sources, lineOf);
  const include = mapGet(matrix, "include");
  if (isSeq(include)) {
    for (const entry of include.items) {
      if (isMap(entry)) {
        collectMatrixValue(mapGet(entry, "node-version"), sources, lineOf);
      }
    }
  }
  return sources;
}

function collectMatrixValue(
  node: Node | undefined,
  sources: NodeVersionSource[],
  lineOf: (node: Node | undefined) => number,
): void {
  if (isScalar(node)) {
    const value = scalarValue(node);
    if (value !== undefined) {
      sources.push({
        value,
        kind: "matrix",
        dynamic: isDynamicExpression(value),
        line: lineOf(node),
      });
    }
    return;
  }
  if (isSeq(node)) {
    for (const item of node.items) {
      if (!isScalar(item)) {
        continue;
      }
      const value = scalarValue(item);
      if (value !== undefined) {
        sources.push({
          value,
          kind: "matrix",
          dynamic: isDynamicExpression(value),
          line: lineOf(item),
        });
      }
    }
  }
}

/** `defaults.run.working-directory` of a job or workflow mapping. */
function readWorkingDirectory(defaults: Node | undefined): string | undefined {
  return scalarValue(mapGet(mapGet(defaults, "run"), "working-directory"));
}

/** Value node of a mapping key, or undefined for a non-map or a missing key. */
function mapGet(node: Node | undefined, key: string): Node | undefined {
  if (!isMap(node)) {
    return undefined;
  }
  for (const pair of node.items) {
    if (isScalar(pair.key) && pair.key.value === key) {
      return isNode(pair.value) ? pair.value : undefined;
    }
  }
  return undefined;
}

/** String form of a scalar value; numbers are stringified (YAML type inference). */
function scalarValue(node: unknown): string | undefined {
  if (!isScalar(node)) {
    return undefined;
  }
  const value: unknown = node.value;
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

/** Maps a node's source offset to its 1-based line. */
function offsetLine(text: string): (node: Node | undefined) => number {
  return (node) => {
    const offset = node?.range?.[0];
    if (offset === undefined) {
      return 1;
    }
    let line = 1;
    const end = Math.min(offset, text.length);
    for (let index = 0; index < end; index += 1) {
      if (text[index] === "\n") {
        line += 1;
      }
    }
    return line;
  };
}

function bounded(message: string): string {
  const text = message.replace(/\s+/g, " ").trim();
  return text.length > MAX_NOTE_LENGTH ? `${text.slice(0, MAX_NOTE_LENGTH - 3)}...` : text;
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
