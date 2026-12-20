import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { readEnvExampleNames } from "./inputs.js";
import { type EnvReference, scanEnvReferences } from "./scan-references.js";

const RULE_ID = "RVT-ENV-001";
const CATEGORY = "environment";
const SEVERITY = "medium" as const;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

export const env001UndocumentedRule: RuleDefinition = {
  id: RULE_ID,
  title: "Environment variable used but undocumented",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks environment variable names referenced in JS/TS sources against the keys documented in .env.example.",
  rationale:
    "A name used in code but missing from .env.example is a deployment failure waiting to happen; neither the runtime nor the language server knows the full environment contract, and values must never be read to check it.",
  detection:
    'Walks non-ignored JS/TS sources with the shared ignore policy, tokenizes them and collects process.env.NAME, process.env["NAME"] and import.meta.env.NAME; dynamic accesses are notes. One finding per undocumented name at its first reference.',
  limitations:
    "Only .env.example at the project root is consulted; dynamic access is not resolved; values are never read; only the token forms documented in RVT-ENV-001 are recognized.",
  applicability: { files: [".env.example"] },
  documentationPath: "docs/rules/RVT-ENV-001.md",
  since: "0.3.0",
  status: "active",
  run: inspectUndocumentedEnvironmentNames,
};

async function inspectUndocumentedEnvironmentNames(context: RuleContext): Promise<RuleOutcome> {
  const example = await readEnvExampleNames(context.root);
  if (!example.present) {
    return { findings: [], notApplicable: "no .env.example at the project root" };
  }
  const documented = new Set(example.names);
  const scan = await scanEnvReferences(
    context.root,
    context.ignore === undefined ? {} : { ignore: context.ignore },
  );

  const firstReference = new Map<string, EnvReference>();
  for (const reference of scan.references) {
    if (!documented.has(reference.name) && !firstReference.has(reference.name)) {
      firstReference.set(reference.name, reference);
    }
  }
  const findings = [...firstReference.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([, reference]) => undocumentedFinding(reference));

  const noteEntries = [
    ...scan.notes,
    ...scan.dynamic.map((entry) => `dynamic environment access at ${entry.file}:${entry.line}`),
  ];
  const note = boundedNote(noteEntries);
  return note === undefined ? { findings } : { findings, note };
}

function undocumentedFinding(reference: EnvReference): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Environment variable used but undocumented",
    message: `Environment variable "${reference.name}" is referenced at ${reference.file}:${reference.line} but is missing from .env.example.`,
    location: { file: reference.file, line: reference.line, column: reference.column },
    evidence: {
      name: reference.name,
      firstReference: `${reference.file}:${reference.line}`,
      documented: false,
    },
    recommendation: `Add ${reference.name} to .env.example (the value can stay empty).`,
  };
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

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
