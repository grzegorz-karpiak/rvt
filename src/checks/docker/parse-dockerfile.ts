import path from "node:path";

/** A file with more instructions than this is rejected instead of half-parsed. */
export const MAX_DOCKERFILE_INSTRUCTIONS = 10_000;

/** More stages than this is not a project RVT wants to inspect. */
export const MAX_DOCKERFILE_STAGES = 100;

/** One joined instruction (after continuations) larger than this is rejected. */
export const MAX_DOCKERFILE_INSTRUCTION_LENGTH = 64 * 1024;

export interface DockerCommand {
  form: "exec" | "shell";
  /** Exec form: the argv. Shell form: the single command text. */
  argv: string[];
  line: number;
}

export interface DockerfilePort {
  port: number;
  /** Last port of a `start-end` range; absent for a single port. */
  end?: number;
  protocol: string;
  line: number;
}

export interface DockerfileCopy {
  sources: string[];
  destination: string;
  /** Stage name or image from `COPY --from`; absent for build-context copies. */
  from?: string;
  line: number;
}

export interface DockerfileHealthcheck {
  form: "exec" | "shell";
  test: string[];
  line: number;
}

export type DockerPackageManager = "apt" | "apk" | "dnf" | "yum" | "microdnf" | "pip" | "npm";

export interface DockerPackageInstall {
  manager: DockerPackageManager;
  packages: string[];
  line: number;
}

export interface DockerfileStage {
  index: number;
  /** Base image reference exactly as written (variables are not resolved). */
  base: string;
  name?: string;
  platform?: string;
  fromLine: number;
  /** Last WORKDIR in the stage, resolved against the previous one. */
  workdir?: string;
  exposedPorts: DockerfilePort[];
  copies: DockerfileCopy[];
  runCommands: Array<{ command: string; line: number }>;
  installedPackages: DockerPackageInstall[];
  entrypoint?: DockerCommand;
  cmd?: DockerCommand;
  healthcheck?: DockerfileHealthcheck;
}

export interface DockerfileModel {
  /** Names of `ARG` instructions before the first `FROM` (values are dropped). */
  globalArgs: string[];
  stages: DockerfileStage[];
}

/**
 * A malformed Dockerfile. The message carries the file, the 1-based line and a
 * reason only: raw instruction text may contain secrets and is never echoed.
 */
export class DockerfileParseError extends Error {
  readonly file: string;
  readonly line: number;

  constructor(file: string, line: number, reason: string) {
    super(`${file}:${line}: ${reason}`);
    this.name = "DockerfileParseError";
    this.file = file;
    this.line = line;
  }
}

interface InstructionLine {
  line: number;
  text: string;
}

/**
 * Parses Dockerfile content into a deterministic stage model. It never reads
 * files or resolves image names; line continuations, comments and
 * case-insensitive instructions are handled, and unsupported instructions are
 * ignored rather than half-parsed.
 */
export function parseDockerfile(content: string, file = "Dockerfile"): DockerfileModel {
  const instructions = splitInstructionLines(content, file);
  if (instructions.length > MAX_DOCKERFILE_INSTRUCTIONS) {
    const excess = instructions[MAX_DOCKERFILE_INSTRUCTIONS];
    throw new DockerfileParseError(
      file,
      excess?.line ?? 1,
      `more than ${MAX_DOCKERFILE_INSTRUCTIONS} instructions`,
    );
  }

  const globalArgs: string[] = [];
  const stages: DockerfileStage[] = [];
  const stageNames = new Set<string>();

  for (const { line, text } of instructions) {
    const space = text.search(/\s/);
    const keyword = (space === -1 ? text : text.slice(0, space)).toUpperCase();
    const args = space === -1 ? "" : text.slice(space + 1).trim();
    if (!/^[A-Z]+$/.test(keyword)) {
      throw new DockerfileParseError(file, line, "malformed instruction");
    }

    if (keyword === "ARG" && stages.length === 0) {
      const name = args.split("=")[0]?.trim();
      if (name !== undefined && name !== "") {
        globalArgs.push(name);
      }
      continue;
    }

    if (keyword === "FROM") {
      if (stages.length >= MAX_DOCKERFILE_STAGES) {
        throw new DockerfileParseError(file, line, `more than ${MAX_DOCKERFILE_STAGES} stages`);
      }
      const from = parseFrom(args, file, line);
      if (from.name !== undefined) {
        const key = from.name.toLowerCase();
        if (stageNames.has(key)) {
          throw new DockerfileParseError(file, line, "duplicate stage name");
        }
        stageNames.add(key);
      }
      stages.push({
        index: stages.length,
        base: from.base,
        ...(from.name === undefined ? {} : { name: from.name }),
        ...(from.platform === undefined ? {} : { platform: from.platform }),
        fromLine: line,
        exposedPorts: [],
        copies: [],
        runCommands: [],
        installedPackages: [],
      });
      continue;
    }

    const stage = stages[stages.length - 1];
    if (stage === undefined) {
      throw new DockerfileParseError(file, line, `${keyword} before the first FROM`);
    }

    switch (keyword) {
      case "COPY":
      case "ADD":
        stage.copies.push(parseCopy(args, file, line));
        break;
      case "RUN": {
        if (args === "") {
          throw new DockerfileParseError(file, line, "RUN needs a command");
        }
        stage.runCommands.push({ command: args, line });
        stage.installedPackages.push(...packageInstalls(args, line));
        break;
      }
      case "EXPOSE":
        stage.exposedPorts.push(...parseExpose(args, file, line));
        break;
      case "WORKDIR": {
        if (args === "") {
          throw new DockerfileParseError(file, line, "WORKDIR needs a path");
        }
        stage.workdir = resolveWorkdir(stage.workdir, args);
        break;
      }
      case "CMD":
        stage.cmd = parseCommand(args, file, line, "CMD");
        break;
      case "ENTRYPOINT":
        stage.entrypoint = parseCommand(args, file, line, "ENTRYPOINT");
        break;
      case "HEALTHCHECK": {
        const healthcheck = parseHealthcheck(args, file, line);
        if (healthcheck === undefined) {
          delete stage.healthcheck;
        } else {
          stage.healthcheck = healthcheck;
        }
        break;
      }
      default:
        // ENV, ARG, LABEL, USER, VOLUME, SHELL, STOPSIGNAL, ONBUILD, ...
        break;
    }
  }

  if (stages.length === 0) {
    throw new DockerfileParseError(file, instructions[0]?.line ?? 1, "no FROM instruction");
  }
  return { globalArgs, stages };
}

/**
 * Joins continuation lines and drops comment lines (Docker removes comments
 * even between continuation lines) while keeping the first physical line.
 */
function splitInstructionLines(content: string, file: string): InstructionLine[] {
  const instructions: InstructionLine[] = [];
  let buffer = "";
  let startLine = 0;

  for (const [index, raw] of content.split(/\r?\n/).entries()) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }
    const line = index + 1;
    if (buffer === "") {
      startLine = line;
    }
    if (trimmed.endsWith("\\")) {
      buffer += `${trimmed.slice(0, -1).trimEnd()} `;
      continue;
    }
    buffer += trimmed;
    instructions.push(completeInstruction(startLine, buffer, file));
    buffer = "";
  }
  if (buffer !== "") {
    instructions.push(completeInstruction(startLine, buffer, file));
  }
  return instructions;
}

function completeInstruction(line: number, text: string, file: string): InstructionLine {
  const trimmed = text.trim();
  if (trimmed.length > MAX_DOCKERFILE_INSTRUCTION_LENGTH) {
    throw new DockerfileParseError(
      file,
      line,
      `instruction longer than ${MAX_DOCKERFILE_INSTRUCTION_LENGTH} characters`,
    );
  }
  return { line, text: trimmed };
}

function parseFrom(
  args: string,
  file: string,
  line: number,
): { base: string; name?: string; platform?: string } {
  const tokens = splitTokens(args);
  let index = 0;
  let platform: string | undefined;
  while (index < tokens.length && tokens[index]?.startsWith("--")) {
    const token = tokens[index] ?? "";
    if (token === "--platform") {
      platform = tokens[index + 1];
      index += 2;
      if (platform === undefined) {
        throw new DockerfileParseError(file, line, "FROM --platform needs a value");
      }
    } else if (token.startsWith("--platform=")) {
      platform = token.slice("--platform=".length);
      index += 1;
    } else {
      throw new DockerfileParseError(file, line, "unsupported FROM flag");
    }
  }

  const base = tokens[index];
  if (base === undefined) {
    throw new DockerfileParseError(file, line, "FROM needs an image");
  }
  index += 1;

  let name: string | undefined;
  if (index < tokens.length) {
    const as = tokens[index]?.toUpperCase();
    const candidate = tokens[index + 1];
    if (as !== "AS" || candidate === undefined) {
      throw new DockerfileParseError(file, line, "FROM accepts only an optional AS <name>");
    }
    name = candidate;
    index += 2;
  }
  if (index < tokens.length) {
    throw new DockerfileParseError(file, line, "FROM accepts only an optional AS <name>");
  }

  return {
    base,
    ...(name === undefined ? {} : { name }),
    ...(platform === undefined ? {} : { platform }),
  };
}

/** COPY/ADD flags whose value may follow as a separate token. */
const COPY_FLAGS_WITH_VALUE = new Set(["--from", "--chown", "--chmod", "--checksum", "--exclude"]);

function parseCopy(args: string, file: string, line: number): DockerfileCopy {
  let rest = args.trim();
  let from: string | undefined;
  const flagPattern = /^--([a-z][a-z-]*)(?:=(\S+))?\s*/;
  for (;;) {
    const match = flagPattern.exec(rest);
    if (match === null) {
      break;
    }
    const [whole, flag = "", inlineValue] = match;
    rest = rest.slice(whole.length);
    let value = inlineValue;
    if (value === undefined && COPY_FLAGS_WITH_VALUE.has(`--${flag}`)) {
      const valueMatch = /^(\S+)\s*/.exec(rest);
      if (valueMatch === null) {
        throw new DockerfileParseError(file, line, `COPY flag --${flag} needs a value`);
      }
      value = valueMatch[1];
      rest = rest.slice(valueMatch[0].length);
    }
    if (flag === "from") {
      from = value;
    }
  }

  if (rest === "") {
    throw new DockerfileParseError(file, line, "COPY needs at least one source and a destination");
  }
  let sources: string[];
  let destination: string;
  if (rest.startsWith("[")) {
    const entries = parseJsonArray(rest, file, line, "COPY");
    if (entries.length < 2) {
      throw new DockerfileParseError(
        file,
        line,
        "COPY JSON form needs at least one source and a destination",
      );
    }
    destination = entries[entries.length - 1] ?? "";
    sources = entries.slice(0, -1);
  } else {
    const tokens = splitTokens(rest);
    if (tokens.length < 2) {
      throw new DockerfileParseError(
        file,
        line,
        "COPY needs at least one source and a destination",
      );
    }
    destination = tokens[tokens.length - 1] ?? "";
    sources = tokens.slice(0, -1);
  }
  return { sources, destination, ...(from === undefined ? {} : { from }), line };
}

function parseExpose(args: string, file: string, line: number): DockerfilePort[] {
  const tokens = splitTokens(args);
  if (tokens.length === 0) {
    throw new DockerfileParseError(file, line, "EXPOSE needs at least one port");
  }
  return tokens.map((token) => {
    const match = /^(\d+)(?:-(\d+))?(?:\/([a-zA-Z0-9]+))?$/.exec(token);
    const port = match === null ? Number.NaN : Number(match[1]);
    const end = match?.[2] === undefined ? undefined : Number(match[2]);
    if (
      match === null ||
      !isValidPort(port) ||
      (end !== undefined && (!isValidPort(end) || end < port))
    ) {
      throw new DockerfileParseError(file, line, "EXPOSE has an invalid port");
    }
    return {
      port,
      ...(end === undefined ? {} : { end }),
      protocol: (match[3] ?? "tcp").toLowerCase(),
      line,
    };
  });
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function resolveWorkdir(current: string | undefined, next: string): string {
  if (next.startsWith("/")) {
    return path.posix.normalize(next);
  }
  return path.posix.normalize(path.posix.join(current ?? "/", next));
}

function parseCommand(args: string, file: string, line: number, keyword: string): DockerCommand {
  if (args === "") {
    throw new DockerfileParseError(file, line, `${keyword} needs a command`);
  }
  if (args.startsWith("[")) {
    return { form: "exec", argv: parseJsonArray(args, file, line, keyword), line };
  }
  return { form: "shell", argv: [args], line };
}

function parseJsonArray(text: string, file: string, line: number, keyword: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DockerfileParseError(file, line, `${keyword} JSON form is not valid JSON`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((entry): entry is string => typeof entry === "string")
  ) {
    throw new DockerfileParseError(
      file,
      line,
      `${keyword} JSON form must be a non-empty array of strings`,
    );
  }
  return parsed;
}

function parseHealthcheck(
  args: string,
  file: string,
  line: number,
): DockerfileHealthcheck | undefined {
  let rest = args.trim();
  if (rest.toUpperCase() === "NONE") {
    return undefined;
  }
  const flagPattern = /^--[a-z][a-z-]*(?:=\S+)?\s*/;
  for (;;) {
    const match = flagPattern.exec(rest);
    if (match === null) {
      break;
    }
    rest = rest.slice(match[0].length);
  }
  const cmd = /^CMD\s+/i.exec(rest);
  if (cmd === null) {
    throw new DockerfileParseError(file, line, "HEALTHCHECK needs CMD or NONE");
  }
  const command = rest.slice(cmd[0].length).trim();
  if (command === "") {
    throw new DockerfileParseError(file, line, "HEALTHCHECK CMD needs a command");
  }
  if (command.startsWith("[")) {
    return { form: "exec", test: parseJsonArray(command, file, line, "HEALTHCHECK"), line };
  }
  return { form: "shell", test: [command], line };
}

const PACKAGE_MANAGERS: Record<string, DockerPackageManager> = {
  "apt-get": "apt",
  apt: "apt",
  apk: "apk",
  dnf: "dnf",
  yum: "yum",
  microdnf: "microdnf",
  pip: "pip",
  pip3: "pip",
  npm: "npm",
};

const INSTALL_SUBCOMMANDS: Record<DockerPackageManager, ReadonlySet<string>> = {
  apt: new Set(["install"]),
  apk: new Set(["add"]),
  dnf: new Set(["install"]),
  yum: new Set(["install"]),
  microdnf: new Set(["install"]),
  pip: new Set(["install"]),
  npm: new Set(["install", "i", "add"]),
};

/**
 * Best-effort package installs from one RUN command: the manager, its install
 * subcommand and the following non-flag tokens. It is a heuristic that feeds
 * the healthcheck rule, not a shell parser.
 */
function packageInstalls(command: string, line: number): DockerPackageInstall[] {
  const tokens = splitTokens(command.replace(/&&|\|\|/g, " ; ").replace(/[;|]/g, " ; "));
  const installs: DockerPackageInstall[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const manager = PACKAGE_MANAGERS[tokens[index] ?? ""];
    const subcommand = tokens[index + 1];
    if (
      manager === undefined ||
      subcommand === undefined ||
      !INSTALL_SUBCOMMANDS[manager].has(subcommand)
    ) {
      continue;
    }
    const packages: string[] = [];
    for (let cursor = index + 2; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor] ?? "";
      if (token === ";") {
        break;
      }
      if (token.startsWith("-")) {
        continue;
      }
      if (PACKAGE_MANAGERS[token] !== undefined) {
        break;
      }
      packages.push(token.split(/[=<>~!]/)[0] ?? token);
    }
    const unique = [...new Set(packages.filter((name) => name !== ""))];
    if (unique.length > 0) {
      installs.push({ manager, packages: unique, line });
    }
  }
  return installs;
}

function splitTokens(text: string): string[] {
  return text.match(/\S+/g) ?? [];
}
