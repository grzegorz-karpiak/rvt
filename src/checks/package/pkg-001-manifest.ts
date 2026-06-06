import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { toPosixPath } from "../../core/stack/evidence.js";

const RULE_ID = "RVT-PKG-001";
const CATEGORY = "package-metadata";
const SEVERITY = "medium" as const;

/** Evidence values are bounded; never dump a manifest or parser text. */
const MAX_ACTUAL_LENGTH = 120;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

/** Strict SemVer 2.0.0 grammar from https://semver.org (no ranges or prefixes). */
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export const pkg001ManifestRule: RuleDefinition = {
  id: RULE_ID,
  title: "Invalid package manifest structure",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description: "Validates package.json structure: name, version, dependencies and workspaces.",
  rationale: "No specialist tool validates RVT's manifest expectations; later rules depend on it.",
  detection: "One finding per invalid field in package.json; parse errors never echo content.",
  limitations: "No dependency existence or registry checks; unreadable manifests yield a note.",
  applicability: { files: ["package.json"], workspaces: true },
  documentationPath: "docs/rules/RVT-PKG-001.md",
  since: "0.1.0",
  status: "active",
  run: inspectWorkspaces,
};

async function inspectWorkspaces(context: RuleContext): Promise<RuleOutcome> {
  const findings: Finding[] = [];
  const notes: string[] = [];

  for (const workspace of context.stack.workspaces) {
    const manifestPath = toPosixPath(path.posix.join(workspace.path, "package.json"));
    let raw: string;
    try {
      raw = await readFile(path.resolve(context.root, workspace.path, "package.json"), "utf8");
    } catch (error) {
      const code = nodeErrorCode(error);
      notes.push(
        code === "ENOENT"
          ? `no package.json in ${workspace.path}`
          : `cannot read ${manifestPath} (${code ?? "unknown error"})`,
      );
      continue;
    }
    findings.push(...inspectManifest(manifestPath, raw));
  }

  return notes.length === 0 ? { findings } : { findings, note: notes.join("; ") };
}

function inspectManifest(manifestPath: string, raw: string): Finding[] {
  const parsed = parseManifest(raw);
  if (!parsed.ok) {
    return [
      manifestFinding(manifestPath, {
        field: "$",
        expected: "a JSON object",
        actual: parsed.actual,
        title: "Manifest is not a JSON object",
        recommendation: "Make package.json a valid JSON object.",
      }),
    ];
  }

  const manifest = parsed.value;
  const findings: Finding[] = [];

  if (typeof manifest.name !== "string" || manifest.name.trim() === "") {
    findings.push(
      manifestFinding(manifestPath, {
        field: "name",
        expected: "a non-empty string",
        actual: describeValue(manifest.name),
        title: "Manifest name is missing or empty",
        recommendation: 'Set "name" to a non-empty string.',
      }),
    );
  }

  if (manifest.private !== true) {
    const version = manifest.version;
    if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
      findings.push(
        manifestFinding(manifestPath, {
          field: "version",
          expected: "a valid semver string",
          actual: describeValue(version),
          title: "Manifest version is not valid semver",
          recommendation: 'Set "version" to a semver string or "private": true.',
        }),
      );
    }
  }

  for (const field of DEPENDENCY_FIELDS) {
    if (!Object.hasOwn(manifest, field)) {
      continue;
    }
    const value = manifest[field];
    if (!isRecord(value)) {
      findings.push(
        manifestFinding(manifestPath, {
          field,
          expected: "an object with string values",
          actual: describeValue(value),
          title: `Dependency field "${field}" is not an object`,
          recommendation: `Make "${field}" an object of version strings.`,
        }),
      );
      continue;
    }
    const offenders = Object.entries(value)
      .filter(([, entry]) => typeof entry !== "string")
      .map(([dependency, entry]) => `${dependency}=${describeValue(entry)}`);
    if (offenders.length > 0) {
      findings.push(
        manifestFinding(manifestPath, {
          field,
          expected: "an object with string values",
          actual: offenders.join(", "),
          title: `Dependency field "${field}" has non-string values`,
          recommendation: `Use string version specifiers in "${field}".`,
        }),
      );
    }
  }

  if (Object.hasOwn(manifest, "workspaces") && !isWorkspaceDeclaration(manifest.workspaces)) {
    findings.push(
      manifestFinding(manifestPath, {
        field: "workspaces",
        expected: "an array of strings or { packages: string[] }",
        actual: describeValue(manifest.workspaces),
        title: "Workspaces declaration has an invalid shape",
        recommendation:
          'Use "workspaces": ["packages/*"] or "workspaces": { "packages": ["packages/*"] }.',
      }),
    );
  }

  return findings;
}

type ParsedManifest =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; actual: string };

function parseManifest(raw: string): ParsedManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Parser messages can quote manifest text; keep evidence free of it.
    return { ok: false, actual: "unparseable JSON" };
  }
  if (isRecord(parsed)) {
    return { ok: true, value: parsed };
  }
  return { ok: false, actual: Array.isArray(parsed) ? "an array" : describeValue(parsed) };
}

function isWorkspaceDeclaration(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.every((entry) => typeof entry === "string");
  }
  if (isRecord(value)) {
    const packages = value.packages;
    return Array.isArray(packages) && packages.every((entry) => typeof entry === "string");
  }
  return false;
}

interface FindingInput {
  field: string;
  expected: string;
  actual: string;
  title: string;
  recommendation: string;
}

function manifestFinding(manifestPath: string, input: FindingInput): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: input.title,
    message: `${manifestPath}: "${input.field}" expected ${input.expected}.`,
    location: { file: manifestPath },
    evidence: {
      manifest: manifestPath,
      field: input.field,
      expected: input.expected,
      actual: input.actual,
    },
    recommendation: input.recommendation,
  };
}

/** JSON-serializable, bounded rendering of a manifest value for evidence. */
function describeValue(value: unknown): string {
  if (value === undefined) {
    return "missing";
  }
  const text = JSON.stringify(value) ?? String(value);
  return text.length > MAX_ACTUAL_LENGTH ? `${text.slice(0, MAX_ACTUAL_LENGTH - 3)}...` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}
