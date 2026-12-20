import { describe, expect, it } from "vitest";
import {
  DockerfileParseError,
  MAX_DOCKERFILE_INSTRUCTION_LENGTH,
  MAX_DOCKERFILE_INSTRUCTIONS,
  MAX_DOCKERFILE_STAGES,
  parseDockerfile,
} from "../../../src/checks/docker/parse-dockerfile.js";

describe("parseDockerfile", () => {
  it("models a multi-stage build with FROM flags, AS names and COPY --from", () => {
    const content = [
      "# syntax=docker/dockerfile:1",
      "ARG NODE_VERSION=22",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is literal
      "FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build",
      "WORKDIR /app",
      "COPY package.json pnpm-lock.yaml ./",
      "RUN npm ci",
      "COPY --from=build /app/dist /app/dist",
      "FROM gcr.io/distroless/nodejs22-debian12 AS runtime",
      "WORKDIR /app",
      "COPY --from=build /app/dist ./dist",
      "EXPOSE 3000 8080/udp",
      "ENV NODE_ENV=production",
      'CMD ["node", "dist/server.js"]',
      'ENTRYPOINT ["/nodejs/bin/node"]',
      'HEALTHCHECK --interval=30s CMD ["node", "healthcheck.js"]',
    ].join("\n");

    const model = parseDockerfile(content);

    expect(model.globalArgs).toEqual(["NODE_VERSION"]);
    expect(model.stages).toHaveLength(2);
    const [build, runtime] = model.stages;
    expect(build).toMatchObject({
      index: 0,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Dockerfile variable syntax is literal
      base: "node:${NODE_VERSION}-alpine",
      name: "build",
      platform: "$BUILDPLATFORM",
      fromLine: 3,
      workdir: "/app",
      runCommands: [{ command: "npm ci", line: 6 }],
      installedPackages: [],
    });
    expect(build?.copies).toEqual([
      { sources: ["package.json", "pnpm-lock.yaml"], destination: "./", line: 5 },
      { sources: ["/app/dist"], destination: "/app/dist", from: "build", line: 7 },
    ]);
    expect(runtime).toMatchObject({
      index: 1,
      base: "gcr.io/distroless/nodejs22-debian12",
      name: "runtime",
      fromLine: 8,
      workdir: "/app",
      exposedPorts: [
        { port: 3000, protocol: "tcp", line: 11 },
        { port: 8080, protocol: "udp", line: 11 },
      ],
      cmd: { form: "exec", argv: ["node", "dist/server.js"], line: 13 },
      entrypoint: { form: "exec", argv: ["/nodejs/bin/node"], line: 14 },
      healthcheck: { form: "exec", test: ["node", "healthcheck.js"], line: 15 },
    });
  });

  it("joins continuations, drops comments and accepts lower-case instructions", () => {
    const content = [
      "fRoM alpine",
      "# comment inside a continuation",
      "RUN apk add --no-cache \\",
      "    curl \\",
      "    ca-certificates",
      "cmd echo hello",
    ].join("\n");

    const [stage] = parseDockerfile(content).stages;

    expect(stage?.base).toBe("alpine");
    expect(stage?.runCommands).toEqual([
      { command: "apk add --no-cache curl ca-certificates", line: 3 },
    ]);
    expect(stage?.installedPackages).toEqual([
      { manager: "apk", packages: ["curl", "ca-certificates"], line: 3 },
    ]);
    expect(stage?.cmd).toEqual({ form: "shell", argv: ["echo hello"], line: 6 });
  });

  it("keeps EXPOSE ranges and protocols", () => {
    const [stage] = parseDockerfile("FROM alpine\nEXPOSE 8000-8010/udp 443").stages;

    expect(stage?.exposedPorts).toEqual([
      { port: 8000, end: 8010, protocol: "udp", line: 2 },
      { port: 443, protocol: "tcp", line: 2 },
    ]);
  });

  it("resolves WORKDIR against the previous one", () => {
    const [stage] = parseDockerfile(
      "FROM alpine\nWORKDIR /srv\nWORKDIR app\nWORKDIR ../other",
    ).stages;

    expect(stage?.workdir).toBe("/srv/other");
  });

  it("parses COPY flags in both forms plus the JSON payload", () => {
    const content = [
      "FROM alpine AS source",
      "FROM alpine",
      "COPY --chown=1000:1000 --from=source /out /app/",
      'COPY --from source --chmod 755 ["a b", "c"]',
    ].join("\n");

    const [stage] = parseDockerfile(content).stages.slice(1);

    expect(stage?.copies).toEqual([
      { sources: ["/out"], destination: "/app/", from: "source", line: 3 },
      { sources: ["a b"], destination: "c", from: "source", line: 4 },
    ]);
  });

  it("keeps exec and shell CMD/ENTRYPOINT forms distinct", () => {
    const [stage] = parseDockerfile(
      'FROM alpine\nCMD ["node", "dist/my app.js"]\nENTRYPOINT node server.js',
    ).stages;

    expect(stage?.cmd).toEqual({ form: "exec", argv: ["node", "dist/my app.js"], line: 2 });
    expect(stage?.entrypoint).toEqual({
      form: "shell",
      argv: ["node server.js"],
      line: 3,
    });
  });

  it("maps HEALTHCHECK NONE to no healthcheck and keeps the shell form", () => {
    const [disabled] = parseDockerfile("FROM alpine\nHEALTHCHECK NONE").stages;
    const [shell] = parseDockerfile(
      "FROM alpine\nHEALTHCHECK --interval=30s CMD curl -f http://localhost/ || exit 1",
    ).stages;

    expect(disabled?.healthcheck).toBeUndefined();
    expect(shell?.healthcheck).toEqual({
      form: "shell",
      test: ["curl -f http://localhost/ || exit 1"],
      line: 2,
    });
  });

  it("extracts apt packages from a chained RUN", () => {
    const [stage] = parseDockerfile(
      [
        "FROM debian",
        "RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*",
      ].join("\n"),
    ).stages;

    expect(stage?.installedPackages).toEqual([
      { manager: "apt", packages: ["curl", "ca-certificates"], line: 2 },
    ]);
  });

  it("never keeps ARG values", () => {
    const sentinel = "planted-arg-value";
    const model = parseDockerfile(`ARG TOKEN=${sentinel}\nARG PLAIN\nFROM alpine`);

    expect(model.globalArgs).toEqual(["TOKEN", "PLAIN"]);
    expect(JSON.stringify(model)).not.toContain(sentinel);
  });

  describe("malformed input", () => {
    const cases: Array<{ name: string; content: string; line: number; reason: string }> = [
      { name: "FROM without an image", content: "FROM", line: 1, reason: "FROM needs an image" },
      {
        name: "COPY with one argument",
        content: "FROM alpine\nCOPY only-one",
        line: 2,
        reason: "COPY needs at least one source and a destination",
      },
      {
        name: "broken CMD JSON",
        content: 'FROM alpine\nCMD ["unterminated',
        line: 2,
        reason: "CMD JSON form is not valid JSON",
      },
      {
        name: "instruction before FROM",
        content: "RUN echo hi\nFROM alpine",
        line: 1,
        reason: "RUN before the first FROM",
      },
      {
        name: "no FROM at all",
        content: "# only a comment\n",
        line: 1,
        reason: "no FROM instruction",
      },
      {
        name: "invalid EXPOSE",
        content: "FROM alpine\nEXPOSE nope",
        line: 2,
        reason: "EXPOSE has an invalid port",
      },
      {
        name: "invalid EXPOSE range",
        content: "FROM alpine\nEXPOSE 9000-1000",
        line: 2,
        reason: "EXPOSE has an invalid port",
      },
      {
        name: "HEALTHCHECK without CMD",
        content: "FROM alpine\nHEALTHCHECK --interval=30s",
        line: 2,
        reason: "HEALTHCHECK needs CMD or NONE",
      },
      {
        name: "duplicate stage name",
        content: "FROM alpine AS one\nFROM alpine AS one",
        line: 2,
        reason: "duplicate stage name",
      },
      {
        name: "unsupported FROM flag",
        content: "FROM --network=host alpine",
        line: 1,
        reason: "unsupported FROM flag",
      },
    ];

    for (const { name, content, line, reason } of cases) {
      it(`rejects ${name} with file and line`, () => {
        expect(() => parseDockerfile(content, "Dockerfile")).toThrow(DockerfileParseError);
        try {
          parseDockerfile(content, "Dockerfile");
        } catch (error) {
          expect(error).toBeInstanceOf(DockerfileParseError);
          expect((error as Error).message).toBe(`Dockerfile:${line}: ${reason}`);
        }
      });
    }

    it("never echoes instruction text that may hold a secret", () => {
      const sentinel = "planted-secret-value";

      try {
        parseDockerfile(`FROM alpine\nCOPY ${sentinel}`);
      } catch (error) {
        expect(error).toBeInstanceOf(DockerfileParseError);
        expect((error as Error).message).not.toContain(sentinel);
        expect((error as Error).message).toMatch(/^Dockerfile:2: /);
      }
    });
  });

  describe("bounds", () => {
    it("rejects more stages than the cap", () => {
      const content = Array.from({ length: MAX_DOCKERFILE_STAGES + 1 }, () => "FROM alpine").join(
        "\n",
      );

      expect(() => parseDockerfile(content)).toThrow(
        new RegExp(
          `Dockerfile:${MAX_DOCKERFILE_STAGES + 1}: more than ${MAX_DOCKERFILE_STAGES} stages`,
        ),
      );
    });

    it("rejects more instructions than the cap", () => {
      const content = [
        "FROM alpine",
        ...Array.from({ length: MAX_DOCKERFILE_INSTRUCTIONS }, () => "ENV A=1"),
      ].join("\n");

      expect(() => parseDockerfile(content)).toThrow(
        new RegExp(
          `:${MAX_DOCKERFILE_INSTRUCTIONS + 1}: more than ${MAX_DOCKERFILE_INSTRUCTIONS} instructions`,
        ),
      );
    });

    it("rejects an instruction longer than the cap", () => {
      const content = `FROM alpine\nRUN ${"x".repeat(MAX_DOCKERFILE_INSTRUCTION_LENGTH)}`;

      expect(() => parseDockerfile(content)).toThrow(
        new RegExp(`Dockerfile:2: instruction longer than ${MAX_DOCKERFILE_INSTRUCTION_LENGTH}`),
      );
    });
  });
});
