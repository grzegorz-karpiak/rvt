// Deterministic stand-in for an external scanner that emits SARIF 2.1.0 or
// RVT JSON (Stage 10 fixtures). Invoked with the current Node executable.
const mode = process.argv[2] ?? "sarif";

function sarif(results) {
  return JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "fake-sarif-scanner",
            version: "2.0.0",
            rules: [{ id: "FS-001", shortDescription: { text: "Unsafe pattern" } }],
          },
        },
        results,
      },
    ],
  });
}

switch (mode) {
  case "sarif":
    process.stdout.write(
      sarif([
        {
          ruleId: "FS-001",
          level: "error",
          message: { text: "Unsafe pattern found." },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: "src/app.ts" },
                region: { startLine: 4, startColumn: 2 },
              },
            },
          ],
          properties: { "security-severity": "8.1" },
        },
        {
          ruleId: "FS-002",
          level: "warning",
          message: { text: "Minor issue without a location." },
        },
      ]),
    );
    break;
  case "empty":
    process.stdout.write(sarif([]));
    break;
  case "invalid":
    process.stdout.write('{ "version": "2.1.0", "runs": [');
    break;
  case "unsupported":
    process.stdout.write(JSON.stringify({ version: "2.0.0", runs: [] }));
    break;
  case "rvt-json":
    process.stdout.write(
      JSON.stringify({
        findings: [{ ruleId: "J-1", title: "JSON finding", message: "From a custom tool." }],
      }),
    );
    break;
  case "secret":
    process.stdout.write(
      sarif([
        {
          ruleId: "FS-003",
          level: "error",
          message: { text: `token=${process.env.RVT_PLANTED_SECRET ?? "unset"}` },
          locations: [
            { physicalLocation: { artifactLocation: { uri: "src/secret.ts" }, region: { startLine: 1 } } },
          ],
        },
      ]),
    );
    break;
  case "crash":
    process.stderr.write("scanner crashed\n");
    process.exitCode = 2;
    break;
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exitCode = 2;
}
