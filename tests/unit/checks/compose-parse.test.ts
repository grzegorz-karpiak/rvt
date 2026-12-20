import { describe, expect, it } from "vitest";
import { parseCompose } from "../../../src/checks/compose/parse-compose.js";

describe("parseCompose", () => {
  it("models services with build, ports, depends_on, env_file and healthcheck", () => {
    const content = [
      "services:",
      "  web:",
      "    build:",
      "      context: .",
      "      dockerfile: Dockerfile.web",
      "    ports:",
      '      - "3000:3000"',
      '      - "127.0.0.1:8080:80/udp"',
      "      - target: 9000",
      "        published: 9090",
      "    depends_on:",
      "      db:",
      "        condition: service_healthy",
      "    env_file:",
      "      - .env.web",
      "      - path: .env.shared",
      "    healthcheck:",
      '      test: ["CMD", "curl", "-f", "http://localhost:3000"]',
      "      interval: 30s",
      "  db:",
      "    image: postgres",
      '    ports: ["5432:5432"]',
      "    depends_on: [web]",
      "    env_file: .env.db",
      "    healthcheck:",
      "      test: pg_isready -U postgres",
    ].join("\n");

    const model = parseCompose(content, "docker-compose.yml");

    expect(model.notes).toEqual([]);
    expect(model.services.map((service) => service.name)).toEqual(["db", "web"]);
    const [db, web] = model.services;
    expect(db).toMatchObject({
      name: "db",
      ports: [{ target: 5432, published: 5432, protocol: "tcp", line: 22 }],
      dependsOn: ["web"],
      envFiles: [".env.db"],
      healthcheck: { form: "shell", test: ["pg_isready -U postgres"], disabled: false },
    });
    expect(web).toMatchObject({
      name: "web",
      build: { context: ".", dockerfile: "Dockerfile.web", line: 4 },
      ports: [
        { target: 3000, published: 3000, protocol: "tcp", line: 7 },
        { target: 80, published: 8080, protocol: "udp", line: 8 },
        { target: 9000, published: 9090, protocol: "tcp", line: 9 },
      ],
      dependsOn: ["db"],
      envFiles: [".env.web", ".env.shared"],
      healthcheck: {
        form: "exec",
        test: ["CMD", "curl", "-f", "http://localhost:3000"],
        disabled: false,
      },
    });
  });

  it("expands anchors, merge keys and flow collections", () => {
    const content = [
      "x-common: &common",
      "  env_file: .env.common",
      "  depends_on: [db]",
      "services:",
      "  web:",
      "    <<: *common",
      '    ports: ["8080:80"]',
      "  db:",
      "    image: postgres",
    ].join("\n");

    const [db, web] = parseCompose(content).services;

    expect(web).toMatchObject({
      name: "web",
      ports: [{ target: 80, published: 8080, protocol: "tcp", line: 7 }],
      dependsOn: ["db"],
      envFiles: [".env.common"],
    });
    expect(db).toMatchObject({ name: "db", ports: [], dependsOn: [], envFiles: [] });
  });

  it("keeps explicit keys over merged ones", () => {
    const content = [
      "x-common: &common",
      "  env_file: .env.common",
      "  depends_on: [db]",
      "services:",
      "  web:",
      "    <<: *common",
      "    env_file: .env.web",
    ].join("\n");

    const [web] = parseCompose(content).services;

    expect(web?.envFiles).toEqual([".env.web"]);
    expect(web?.dependsOn).toEqual(["db"]);
  });

  it("records an invalid YAML document as a bounded note, never a throw", () => {
    const model = parseCompose("services:\n  web: [\n", "compose.yaml");

    expect(model.services).toEqual([]);
    expect(model.notes).toHaveLength(1);
    expect(model.notes[0]).toMatch(/^compose\.yaml: invalid YAML \(line \d+\)$/);
  });

  it("returns an empty model for a non-map root or missing services", () => {
    expect(parseCompose("- just\n- a list")).toEqual({
      file: "docker-compose.yml",
      services: [],
      notes: [],
    });
    expect(parseCompose('version: "3"')).toEqual({
      file: "docker-compose.yml",
      services: [],
      notes: [],
    });
  });

  it("notes a service that is not a map and skips it", () => {
    const model = parseCompose("services:\n  web: 8080\n", "compose.yaml");

    expect(model.services).toEqual([]);
    expect(model.notes).toEqual(['compose.yaml: service "web" is not a map']);
  });

  it("notes port ranges and invalid ports while keeping the valid ones", () => {
    const content = [
      "services:",
      "  web:",
      "    ports:",
      '      - "3000-3005:3000-3005"',
      '      - "not-a-port"',
      '      - ":80"',
      '      - "80"',
    ].join("\n");

    const [web] = parseCompose(content, "compose.yaml").services;

    expect(web?.ports).toEqual([
      { target: 80, protocol: "tcp", line: 6 },
      { target: 80, protocol: "tcp", line: 7 },
    ]);
  });

  it("notes invalid long-form ports and unsupported entries", () => {
    const content = [
      "services:",
      "  web:",
      "    ports:",
      "      - target: 70000",
      "      - {}",
      "      - [1, 2]",
    ].join("\n");

    const model = parseCompose(content, "compose.yaml");

    expect(model.services[0]?.ports).toEqual([]);
    expect(model.notes).toEqual([
      'compose.yaml: service "web" has an invalid port target',
      'compose.yaml: service "web" has an unsupported port entry',
    ]);
  });

  it("reads env_file map entries and a disabled healthcheck", () => {
    const content = [
      "services:",
      "  web:",
      "    env_file:",
      "      path: .env.web",
      "      required: false",
      "    healthcheck:",
      "      disable: true",
      '      test: ["CMD", "curl", "-f", "http://localhost"]',
    ].join("\n");

    const [web] = parseCompose(content).services;

    expect(web).toMatchObject({
      envFiles: [".env.web"],
      healthcheck: {
        form: "exec",
        test: ["CMD", "curl", "-f", "http://localhost"],
        disabled: true,
      },
    });
  });

  it("keeps depends_on names unique in document order", () => {
    const content = [
      "services:",
      "  web:",
      "    depends_on: [db, cache, db]",
      "  db: {}",
      "  cache: {}",
    ].join("\n");

    const web = parseCompose(content).services.find((service) => service.name === "web");

    expect(web?.dependsOn).toEqual(["db", "cache"]);
  });
});
