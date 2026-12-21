// Deterministic stand-in for a user-defined custom check (Stage 9 fixtures).
// It is always invoked with the current Node executable, never through a shell.
const mode = process.argv[2] ?? "pass";

switch (mode) {
  case "pass":
    process.exit(0);
  case "fail":
    process.stderr.write("custom check failed\n");
    process.exitCode = 3;
    break;
  case "timeout":
    setTimeout(() => {}, 60_000);
    break;
  case "json":
    process.stdout.write(
      JSON.stringify({
        findings: [
          {
            ruleId: "no-debug",
            severity: "medium",
            title: "Debug statement",
            message: `Remove the debugger statement${
              process.env.RVT_PLANTED_SECRET === undefined
                ? ""
                : ` (${process.env.RVT_PLANTED_SECRET})`
            }.`,
            location: { file: "src/index.ts", line: 2 },
          },
        ],
      }),
    );
    break;
  case "empty-json":
    process.stdout.write('{"findings":[]}');
    break;
  case "bad-json":
    process.stdout.write('{"findings": [');
    break;
  case "huge": {
    const chunk = "x".repeat(1024 * 1024);
    for (let index = 0; index < 10; index++) {
      process.stdout.write(chunk);
    }
    break;
  }
  case "env-echo":
    process.stderr.write(`token=${process.env.RVT_PLANTED_SECRET ?? "unset"}`);
    process.exitCode = 1;
    break;
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exitCode = 2;
}
