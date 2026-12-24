// aimock's own CLI, started strict: it refuses what the real providers refuse (sampling settings a
// Claude model won't take, among others), where a lenient aimock would answer anyway. The Python
// Bots' tests start it through aimock-pytest (`AIMOCK_CLI_PATH`), which has no strict switch of its
// own; `AIMOCK_STRICT_CLI` is the real CLI it downloaded (shared/strict_aimock.py).
const cli = process.env.AIMOCK_STRICT_CLI;
if (!cli)
  throw new Error("AIMOCK_STRICT_CLI names no aimock CLI to start strict.");
process.argv.push("--strict");
await import(cli);
