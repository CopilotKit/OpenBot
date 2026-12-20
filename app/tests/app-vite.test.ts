// A test's Vite runs alongside any other Vite of the app.
//
// Since Vite 8.4 the Vite CLI locks its project, and a second `vite` of the same project exits while
// the first runs. A test that builds the app failed in CI because another test was building it at
// the same time (browser shard 8 of 8, 20 Dec 2026), and a test that starts the dev server fails
// the same way on a machine where the app's dev server is already up. Every test starts the app's
// Vite through `appVite` (app-vite.ts), to a place of its own, alongside the others.
//
// Here, the app's dev server is up, started as `bun run dev` starts it, holding the lock; a test's
// dev server, started through `appVite` on another port, still starts and answers.
import { afterAll, expect, test } from "bun:test";
import { reservePort } from "../../tests/support/reserved-port";
import { waitUntil } from "../../tests/support/wait-until";
import { APP, appVite } from "./app-vite";

const running: ReturnType<typeof Bun.spawn>[] = [];

afterAll(async () => {
  for (const vite of running) vite.kill();
  await Promise.all(running.map((vite) => vite.exited));
});

/** Whether the dev server on `port` answers, or why it can't: it exited, and what it said. */
async function answers(port: number) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/`)).ok;
  } catch {
    return false; // Not listening yet.
  }
}

test("a test's dev server starts while the app's own dev server is up", async () => {
  const serverPort = await reservePort();
  const env = { ...process.env, SERVER_PORT: String(serverPort) };

  // The person's own dev server, as `bun run dev` starts it: it takes the lock for the app.
  const ownPort = await reservePort();
  const own = Bun.spawn(
    [
      process.execPath,
      "--bun",
      "node_modules/vite/bin/vite.js",
      "--port",
      String(ownPort),
      "--strictPort",
    ],
    {
      cwd: APP,
      env: { ...env, APP_PORT: String(ownPort) },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  running.push(own);
  await waitUntil(
    () => answers(ownPort),
    "the app's own dev server to answer",
    {
      every: 200,
      within: 80_000,
    },
  );

  // A test's, beside it.
  const testPort = await reservePort();
  const ours = appVite(["--port", String(testPort), "--strictPort"], {
    env: { ...env, APP_PORT: String(testPort) },
    stdout: "ignore",
    stderr: "pipe",
  });
  running.push(ours);
  let exited: number | null = null;
  ours.exited.then((code) => {
    exited = code;
  });
  await waitUntil(
    async () => exited !== null || (await answers(testPort)),
    "the test's dev server to answer, or to exit",
    { every: 200, within: 80_000 },
  );
  const said = exited === null ? "" : await new Response(ours.stderr).text();
  // It did not exit: it is up, beside the other, and answers.
  expect({ exited, said: said.trim() }).toEqual({ exited: null, said: "" });
  expect(await answers(testPort)).toBe(true);
}, 180_000);
