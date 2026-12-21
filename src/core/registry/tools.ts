import { constants as fsConstants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import { runProcess } from "../../process/exec.js";
import { redactExcerpt } from "../../process/redact.js";
import {
  DEFAULT_ACTIONLINT_PROFILES,
  DEFAULT_KNIP_PROFILES,
  DEFAULT_TOOL_TIMEOUT_MS,
  DEFAULT_TRIVY_PROFILES,
  DEFAULT_TRIVY_TIMEOUT_MS,
  DEFAULT_ZIZMOR_PROFILES,
  type EffectiveConfig,
  type EffectiveToolConfig,
  type ToolActivation,
} from "../config/defaults.js";
import type { ProfileName } from "../result/envelope.js";

/** Timeout of one `--version` probe: version detection must never hang a command. */
export const VERSION_PROBE_TIMEOUT_MS = 10_000;

/** Byte cap for the captured `--version` output. */
const VERSION_OUTPUT_LIMIT_BYTES = 64 * 1024;

/** Characters of redacted probe output kept in a readiness reason. */
const VERSION_EXCERPT_LENGTH = 200;

/** Ids of the external tools RVT integrates. */
export type ToolId = "knip" | "trivy" | "actionlint" | "zizmor";

/** Database/check-bundle metadata a tool exposes in its version output. */
export interface ToolDatabaseInfo {
  version?: string;
  updatedAt?: string;
  digest?: string;
}

/** How one external tool is discovered, probed and reported. */
export interface ToolDefinition {
  id: ToolId;
  displayName: string;
  /** Executable names tried on PATH, in order. */
  executableNames: readonly string[];
  /** Arguments that print the version. */
  versionArgs: readonly string[];
  /** Documented semver range of supported versions. */
  supportedRange: string;
  defaultTimeoutMs: number;
  defaultProfiles: readonly ProfileName[];
  documentationPath: string;
  /**
   * Reads database/check-bundle metadata from the version output. Tools that
   * expose none leave it unset, and fields the tool does not print are omitted.
   */
  parseDatabaseInfo?: (versionOutput: string) => ToolDatabaseInfo | undefined;
}

/** Knip: the first external integration (Stage 5). */
export const KNIP_TOOL: ToolDefinition = {
  id: "knip",
  displayName: "Knip",
  executableNames: ["knip"],
  versionArgs: ["--version"],
  // Pinned from the recorded Knip 5.88.1 and 6.56.2 fixtures (S5-06).
  supportedRange: ">=5 <7",
  defaultTimeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
  defaultProfiles: DEFAULT_KNIP_PROFILES,
  documentationPath: "docs/tools/knip.md",
};

/** Trivy: vulnerability and secret scanning (Stage 6). */
export const TRIVY_TOOL: ToolDefinition = {
  id: "trivy",
  displayName: "Trivy",
  executableNames: ["trivy"],
  versionArgs: ["--version"],
  // Pinned from the recorded Trivy 0.77.0 real run (S6-07).
  supportedRange: ">=0.77 <1",
  defaultTimeoutMs: DEFAULT_TRIVY_TIMEOUT_MS,
  defaultProfiles: DEFAULT_TRIVY_PROFILES,
  documentationPath: "docs/tools/trivy.md",
  parseDatabaseInfo: parseTrivyVersionMetadata,
};

/** actionlint: GitHub Actions workflow linting (Stage 11). */
export const ACTIONLINT_TOOL: ToolDefinition = {
  id: "actionlint",
  displayName: "actionlint",
  executableNames: ["actionlint"],
  versionArgs: ["--version"],
  // Pinned from the first recorded real run; actionlint releases are 1.x.
  supportedRange: ">=1 <2",
  defaultTimeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
  defaultProfiles: DEFAULT_ACTIONLINT_PROFILES,
  documentationPath: "docs/tools/actionlint.md",
};

/** zizmor: GitHub Actions security audits (Stage 12). */
export const ZIZMOR_TOOL: ToolDefinition = {
  id: "zizmor",
  displayName: "zizmor",
  executableNames: ["zizmor"],
  versionArgs: ["--version"],
  // Pinned from the first recorded real run (S12-06); zizmor releases are 1.x.
  supportedRange: ">=1 <2",
  defaultTimeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
  defaultProfiles: DEFAULT_ZIZMOR_PROFILES,
  documentationPath: "docs/tools/zizmor.md",
};

/** Every tool RVT knows about, in report order. */
export const BUILTIN_TOOLS: readonly ToolDefinition[] = [
  KNIP_TOOL,
  TRIVY_TOOL,
  ACTIONLINT_TOOL,
  ZIZMOR_TOOL,
];

/** Discovery outcome; `skipped` exists only when the activation is `disabled`. */
export type ToolStatus = "available" | "unavailable" | "unsupported" | "skipped";

/** What discovery learned about one tool, independent of activation. */
export type ToolReadiness =
  | { status: "available"; path: string; version: string }
  | { status: "unavailable"; reason: string; hint: string }
  | { status: "unsupported"; path: string; version: string; reason: string; hint: string };

/**
 * The serializable document of `rvt tools list` / `rvt tools check`.
 * Property order is the JSON contract.
 */
export interface ToolReport {
  id: string;
  displayName: string;
  activation: ToolActivation;
  status: ToolStatus;
  path: string | null;
  version: string | null;
  /** Database/check-bundle metadata, only when the tool exposed it. */
  database?: ToolDatabaseInfo;
  supportedRange: string;
  profiles: ProfileName[];
  documentationPath: string;
  reason?: string;
  hint?: string;
}

export interface InspectToolsOptions {
  /** Project root; the configured executable path resolves against it. */
  root: string;
  /** Effective configuration after the defaults merge. */
  config: EffectiveConfig;
  /** Environment used only for PATH/PATHEXT resolution; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Platform override for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Timeout of one `--version` probe; defaults to `VERSION_PROBE_TIMEOUT_MS`. */
  versionTimeoutMs?: number;
}

/** What executable resolution needs; injectable so tests never depend on the host. */
export interface ResolveEnvironment {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

interface InspectContext {
  root: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  versionTimeoutMs: number;
}

/** One report per known tool, in registry order. */
export async function inspectTools(options: InspectToolsOptions): Promise<ToolReport[]> {
  const context: InspectContext = {
    root: path.resolve(options.root),
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
    versionTimeoutMs: options.versionTimeoutMs ?? VERSION_PROBE_TIMEOUT_MS,
  };
  // The Record makes a future second tool a compile error until it is mapped.
  const settings: Record<ToolDefinition["id"], EffectiveToolConfig> = {
    knip: options.config.tools.knip,
    trivy: options.config.tools.trivy,
    actionlint: options.config.tools.actionlint,
    zizmor: options.config.tools.zizmor,
  };

  const reports: ToolReport[] = [];
  for (const tool of BUILTIN_TOOLS) {
    reports.push(await inspectTool(tool, settings[tool.id], context));
  }
  return reports;
}

/** True when a `required` tool is missing or unsupported: `tools check` then exits 2. */
export function hasUnreadyRequiredTool(reports: readonly ToolReport[]): boolean {
  return reports.some(
    (report) =>
      report.activation === "required" &&
      (report.status === "unavailable" || report.status === "unsupported"),
  );
}

async function inspectTool(
  tool: ToolDefinition,
  settings: EffectiveToolConfig,
  context: InspectContext,
): Promise<ToolReport> {
  if (settings.enabled === "disabled") {
    return buildReport(tool, settings, {
      status: "skipped",
      path: null,
      version: null,
      reason: "disabled by configuration",
    });
  }

  const executable = await resolveToolExecutable(tool, settings, context);
  if (executable === undefined) {
    return buildReport(tool, settings, {
      status: "unavailable",
      path: null,
      version: null,
      reason:
        settings.path === null
          ? `${tool.displayName} executable not found on PATH`
          : `${tool.displayName} executable not found: ${settings.path}`,
      hint: `Install ${tool.displayName} or set tools.${tool.id}.path in rvt.config.json.`,
    });
  }

  const probe = await probeVersion(tool, executable, context);
  if ("reason" in probe) {
    return buildReport(tool, settings, {
      status: "unavailable",
      path: null,
      version: null,
      reason: probe.reason,
      hint: probe.hint,
    });
  }

  if (!semver.satisfies(probe.version, tool.supportedRange)) {
    return buildReport(tool, settings, {
      status: "unsupported",
      path: executable,
      version: probe.version,
      reason: `${tool.displayName} ${probe.version} is outside the supported range ${tool.supportedRange}`,
      hint: `Use a supported ${tool.displayName} version (${tool.supportedRange}) or update RVT.`,
    });
  }

  return buildReport(tool, settings, {
    status: "available",
    path: executable,
    version: probe.version,
    ...(probe.database === undefined ? {} : { database: probe.database }),
  });
}

interface ReportInput {
  status: ToolStatus;
  path: string | null;
  version: string | null;
  database?: ToolDatabaseInfo;
  reason?: string;
  hint?: string;
}

/**
 * Builds the report with the contract's property order. Optional fields are
 * omitted, never set to `undefined` (`exactOptionalPropertyTypes`).
 */
function buildReport(
  tool: ToolDefinition,
  settings: EffectiveToolConfig,
  input: ReportInput,
): ToolReport {
  return {
    id: tool.id,
    displayName: tool.displayName,
    activation: settings.enabled,
    status: input.status,
    path: input.path,
    version: input.version,
    ...(input.database === undefined ? {} : { database: input.database }),
    supportedRange: tool.supportedRange,
    profiles: [...settings.profiles],
    documentationPath: tool.documentationPath,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.hint === undefined ? {} : { hint: input.hint }),
  };
}

/** `tools.<id>.path` wins over PATH; the config loader already confined it to the root. */
async function resolveToolExecutable(
  tool: ToolDefinition,
  settings: EffectiveToolConfig,
  context: InspectContext,
): Promise<string | undefined> {
  const environment: ResolveEnvironment = {
    env: context.env,
    platform: context.platform,
  };
  if (settings.path !== null) {
    return findExecutable(path.resolve(context.root, settings.path), environment);
  }
  return findOnPath(tool.executableNames, environment);
}

/** Resolves the first executable `name` on PATH (PATHEXT-aware on Windows). */
export async function findOnPath(
  names: readonly string[],
  environment: ResolveEnvironment,
): Promise<string | undefined> {
  const pathValue = environmentVariable(environment.env, "PATH") ?? "";
  const entries = pathValue.split(path.delimiter);
  const directories = entries.filter((entry) => entry.length > 0);
  for (const name of names) {
    for (const directory of directories) {
      const found = await findExecutable(path.join(directory, name), environment);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/** The executable file at `base`, trying `PATHEXT` candidates on Windows. */
export async function findExecutable(
  base: string,
  environment: ResolveEnvironment,
): Promise<string | undefined> {
  for (const candidate of executableCandidates(base, environment)) {
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function executableCandidates(base: string, environment: ResolveEnvironment): string[] {
  if (environment.platform !== "win32") {
    return [base];
  }
  if (path.extname(base).length > 0) {
    return [base];
  }
  const extensions = (environmentVariable(environment.env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((extension) => extension.length > 0);
  return extensions.map((extension) => `${base}${extension}`);
}

async function isExecutableFile(file: string): Promise<boolean> {
  try {
    const stats = await stat(file);
    if (!stats.isFile()) {
      return false;
    }
    // X_OK is a no-op on Windows; it still rejects non-executables on POSIX.
    await access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Case-insensitive lookup: Windows exposes PATH as `Path` or `PATH`. */
function environmentVariable(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) {
    return direct;
  }
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

type VersionProbe =
  { version: string; database?: ToolDatabaseInfo } | { reason: string; hint: string };

async function probeVersion(
  tool: ToolDefinition,
  executable: string,
  context: InspectContext,
): Promise<VersionProbe> {
  const result = await runProcess({
    command: executable,
    args: [...tool.versionArgs],
    cwd: context.root,
    timeoutMs: context.versionTimeoutMs,
    maxStdoutBytes: VERSION_OUTPUT_LIMIT_BYTES,
    maxStderrBytes: VERSION_OUTPUT_LIMIT_BYTES,
  });

  const hint = `Check that ${tool.displayName} runs in this project; set tools.${tool.id}.path if it is not on PATH.`;
  if (!result.ok) {
    const detail = excerpt(result.stderr, result.stdout);
    return {
      reason: `${tool.displayName} ${tool.versionArgs.join(" ")} failed (${result.code})${detail}`,
      hint,
    };
  }
  if (result.exitCode !== 0) {
    const detail = excerpt(result.stderr, result.stdout);
    return {
      reason: `${tool.displayName} ${tool.versionArgs.join(" ")} exited with code ${result.exitCode ?? "unknown"}${detail}`,
      hint,
    };
  }

  const output = `${result.stdout}\n${result.stderr}`;
  const version = parseVersion(output);
  if (version === undefined) {
    return {
      reason: `could not determine the ${tool.displayName} version`,
      hint: `Run "${tool.executableNames[0] ?? tool.id} ${tool.versionArgs.join(" ")}" by hand to see its output.`,
    };
  }
  const database = tool.parseDatabaseInfo?.(output);
  return database === undefined ? { version } : { version, database };
}

/** Redacted, single-line, bounded tail of the probe output for a reason string. */
function excerpt(stderr: string, stdout: string): string {
  const text = stderr.trim().length > 0 ? stderr : stdout;
  const excerptText = redactExcerpt(text, VERSION_EXCERPT_LENGTH).text;
  const redacted = excerptText.replace(/\s+/g, " ").trim();
  return redacted.length === 0 ? "" : `: ${redacted}`;
}

const VERSION_PATTERN = /(?<![\w.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/;

/** First valid semver in the tool output; banners and prefixes are ignored. */
export function parseVersion(output: string): string | undefined {
  const match = VERSION_PATTERN.exec(output);
  const candidate = match?.[1];
  if (candidate === undefined) {
    return undefined;
  }
  return semver.valid(candidate) ?? undefined;
}

/**
 * Reads the metadata blocks `trivy --version` prints: the vulnerability DB
 * version and update time, plus the check-bundle digest when Trivy has one.
 * The JSON report carries none of this, and fields that were not printed are
 * omitted rather than invented.
 */
export function parseTrivyVersionMetadata(output: string): ToolDatabaseInfo | undefined {
  const metadata: ToolDatabaseInfo = {};
  let section: "database" | "bundle" | undefined;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }
    if (line === "Vulnerability DB:") {
      section = "database";
      continue;
    }
    if (line === "Check Bundle:") {
      section = "bundle";
      continue;
    }
    // A non-indented line is a new top-level entry, so the current block ended.
    if (!/^\s/.test(rawLine)) {
      section = undefined;
      continue;
    }
    if (section === undefined) {
      continue;
    }
    const separator = line.indexOf(":");
    if (separator < 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (value === "") {
      continue;
    }
    if (section === "database" && key === "Version" && metadata.version === undefined) {
      metadata.version = value;
    } else if (section === "database" && key === "UpdatedAt" && metadata.updatedAt === undefined) {
      metadata.updatedAt = value;
    } else if (section === "bundle" && key === "Digest" && metadata.digest === undefined) {
      metadata.digest = value;
    }
  }
  return Object.keys(metadata).length === 0 ? undefined : metadata;
}
