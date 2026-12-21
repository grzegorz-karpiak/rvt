import { actionlintAdapter } from "../../adapters/actionlint/index.js";
import { knipAdapter } from "../../adapters/knip/index.js";
import { trivyAdapter } from "../../adapters/trivy/index.js";
import { zizmorAdapter } from "../../adapters/zizmor/index.js";
import type { EffectiveConfig } from "../config/defaults.js";
import type { ProcessResult, ProcessSpec } from "../../process/exec.js";
import type { Finding } from "../result/types.js";
import type { StackModel } from "../stack/model.js";
import type { ToolId } from "./tools.js";

/** Everything an adapter needs to build one invocation; the tool is already resolved. */
export interface AdapterContext {
  /** Absolute, normalized repository root; also the process working directory. */
  root: string;
  stack: StackModel;
  /** The tool as discovered: available and version-checked, never a guess. */
  tool: {
    id: ToolId;
    path: string;
    version: string;
  };
  /** Effective timeout: configuration wins over the tool default. */
  timeoutMs: number;
  /** Effective configuration, so an adapter can read its own tool settings. */
  config: EffectiveConfig;
}

/** A parse either yields contract-v1 findings or a typed operational error. */
export type AdapterParseResult =
  | { ok: true; findings: Finding[]; note?: string }
  | { ok: false; code: "RVT_PARSE_ERROR"; message: string; hint?: string };

/** How one external tool integration invokes and interprets its tool. */
export interface AdapterDefinition {
  id: string;
  displayName: string;
  /** Check id used in the report, e.g. "tool:knip". */
  checkId: string;
  toolId: ToolId;
  /** Whether the detected stack makes this adapter worth running. */
  applicability(stack: StackModel): boolean;
  /** Builds a shell-free process spec; arguments are always an array. */
  buildInvocation(context: AdapterContext): ProcessSpec;
  /** Interprets exit code and output together; 0/1 has no universal meaning. */
  parse(input: { stdout: string; stderr: string; process: ProcessResult }): AdapterParseResult;
  defaultTimeoutMs: number;
  docs: string;
}

/** Every adapter RVT ships, in report order. */
export const BUILTIN_ADAPTERS: readonly AdapterDefinition[] = [
  knipAdapter,
  trivyAdapter,
  actionlintAdapter,
  zizmorAdapter,
];

export function listAdapters(): readonly AdapterDefinition[] {
  return BUILTIN_ADAPTERS;
}

export function getAdapter(id: string): AdapterDefinition | undefined {
  return BUILTIN_ADAPTERS.find((adapter) => adapter.id === id);
}

/** Adapters that integrate a given tool, in report order. */
export function getAdaptersForTool(toolId: AdapterDefinition["toolId"]): AdapterDefinition[] {
  return BUILTIN_ADAPTERS.filter((adapter) => adapter.toolId === toolId);
}
