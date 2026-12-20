import type { RuleContext, RuleDefinition, RuleOutcome } from "../../core/registry/types.js";
import type { Finding } from "../../core/result/types.js";
import { type ComposeEnvKey, readComposeEnvKeys, readEnvExampleNames } from "./inputs.js";

const RULE_ID = "RVT-ENV-002";
const CATEGORY = "environment";
const SEVERITY = "medium" as const;

/** Notes are bounded: the contract carries one reason string, not a log. */
const MAX_NOTE_LENGTH = 300;
const MAX_NOTE_ENTRIES = 5;

export const env002ComposeEnvRule: RuleDefinition = {
  id: RULE_ID,
  title: "Compose environment name not documented",
  category: CATEGORY,
  defaultSeverity: SEVERITY,
  description:
    "Cross-checks environment names used by Docker Compose services against the keys documented in .env.example.",
  rationale:
    "A Compose service that expects a variable missing from .env.example fails at deploy time on someone else's machine; values must never be read to catch it, only names.",
  detection:
    "Parses every discovered Compose file with the YAML parser, collects environment keys from map and list forms and env_file file names only, then reports each key absent from .env.example.",
  limitations:
    "Only .env.example at the project root is consulted; env_file contents, Compose interpolation and values are never read; external orchestration-provided variables cannot be known.",
  applicability: { files: [".env.example", "docker-compose.yml", "compose.yaml"] },
  documentationPath: "docs/rules/RVT-ENV-002.md",
  since: "0.3.0",
  status: "active",
  run: inspectComposeEnvironmentNames,
};

async function inspectComposeEnvironmentNames(context: RuleContext): Promise<RuleOutcome> {
  const composeFiles = context.stack.infrastructure.composeFiles;
  if (composeFiles.length === 0) {
    return { findings: [], notApplicable: "no Docker Compose file detected" };
  }
  const example = await readEnvExampleNames(context.root);
  if (!example.present) {
    return { findings: [], notApplicable: "no .env.example at the project root" };
  }
  const documented = new Set(example.names);
  const inputs = await readComposeEnvKeys(context.root, composeFiles);

  const findings = inputs.keys
    .filter((entry) => !documented.has(entry.key))
    .map((entry) => undocumentedComposeFinding(entry))
    .sort(compareFindings);

  const note = boundedNote(inputs.notes);
  return note === undefined ? { findings } : { findings, note };
}

function undocumentedComposeFinding(entry: ComposeEnvKey): Finding {
  return {
    ruleId: RULE_ID,
    source: { type: "builtin", id: "rvt-core" },
    severity: SEVERITY,
    category: CATEGORY,
    title: "Compose environment name not documented",
    message: `Environment variable "${entry.key}" used by service "${entry.service}" in ${entry.composeFile} is not documented in .env.example.`,
    location: {
      file: entry.composeFile,
      ...(entry.line === undefined ? {} : { line: entry.line }),
    },
    evidence: {
      service: entry.service,
      key: entry.key,
      composeFile: entry.composeFile,
      documented: false,
    },
    recommendation: `Add ${entry.key} to .env.example (the value can stay empty).`,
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

function compareFindings(left: Finding, right: Finding): number {
  return (
    compare(String(left.evidence.composeFile), String(right.evidence.composeFile)) ||
    compare(String(left.evidence.service), String(right.evidence.service)) ||
    compare(String(left.evidence.key), String(right.evidence.key))
  );
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}
