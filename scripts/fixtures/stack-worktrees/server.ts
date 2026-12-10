// The server's container, as the fake `docker` beside this file starts it: on its published port,
// answering as OpenBot, with the settings file Compose would have handed it (scripts/server-env.ts
// writes it), so a test can read what the server was started with.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const port = Number(process.argv[2]);
const settings = parseEnv(readFileSync(process.argv[3] as string, "utf8"));

Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/copilotkit/info")
      return Response.json({
        licenseStatus: "valid",
        mode: "test",
        agents: { assistant: {} },
      });
    if (path === "/test/settings")
      return Response.json({ origins: settings.TRUSTED_ORIGINS ?? "" });
    return new Response("not found", { status: 404 });
  },
});
