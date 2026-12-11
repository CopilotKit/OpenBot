import { expect, test, setDefaultTimeout } from "bun:test";
import path from "node:path";
import {
  findInRepository,
  findInSource,
} from "../scripts/test-servers-on-loopback";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1,235 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * Every server a test starts listens on 127.0.0.1, port 0 (scripts/test-servers-on-loopback.ts).
 *
 * A stand-in agent in the backend's tests listened on every address, on a port the system called
 * free, while another process on the machine held that port on 127.0.0.1. The run dialled
 * 127.0.0.1 and got somebody else's 401. The same check runs in both repositories, on the same rule.
 */

const problems = (text: string) =>
  findInSource("x.test.ts", text).map((one) => one.problem);

test("the stand-in as on-demand-tools.test.ts wrote it is found, and as it is now written is not", () => {
  expect(
    problems(`const server = Bun.serve({
      port: 0,
      fetch: async (request) => new Response("ok"),
    });`),
  ).toEqual(["Bun.serve: no hostname, so it listens on every address"]);
  expect(
    problems(`const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => new Response("ok"),
    });`),
  ).toEqual([]);
});

test("every address, a fixed port, a missing port and a Node server's listen are each found", () => {
  expect(
    problems(`Bun.serve({ hostname: "0.0.0.0", port: 3001, fetch });`),
  ).toEqual([
    'Bun.serve: hostname is "0.0.0.0", not "127.0.0.1"; a fixed port (3001), not port 0',
  ]);
  expect(problems(`Bun.serve({ hostname: "127.0.0.1", fetch });`)).toEqual([
    "Bun.serve: no port, so it takes the runtime's default",
  ]);
  expect(problems(`Bun.serve(options);`)).toHaveLength(1);
  expect(problems(`server.listen(0, () => resolve());`)).toEqual([
    "server.listen: no host, so it listens on every address",
  ]);
  expect(problems(`server.listen();`)).toHaveLength(1);
  expect(
    problems(
      `function start(port = 7400, hostname = "0.0.0.0") { return Bun.serve({ port, hostname, fetch }); }`,
    ),
  ).toEqual([
    'Bun.serve: hostname is "0.0.0.0", not "127.0.0.1"; a fixed port (7400), not port 0',
  ]);
  expect(problems(`server.listen({ port: 8080, host: "127.0.0.1" });`)).toEqual(
    ["server.listen: a fixed port (8080), not port 0"],
  );
  // The placeholder as written in a test's source: `${server.port}`.
  const port = `${"$"}{server.port}`;
  expect(problems(`const base = \`http://localhost:${port}/\`;`)).toEqual([
    `dials localhost:${port}, not 127.0.0.1`,
  ]);
});

test("loopback on port 0, a reserved port, a socket file and a Postgres LISTEN pass", () => {
  expect(
    problems(`
      Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
      Bun.listen({ hostname: "127.0.0.1", port: 0, socket: {} });
      Bun.serve({ hostname: "127.0.0.1", port: await reservePort(), fetch });
      Bun.serve({ hostname: options.hostname ?? "127.0.0.1", port: options.port ?? 0, fetch });
      Bun.serve({ unix: "/tmp/x.sock", fetch });
      server.listen(0, "127.0.0.1", () => resolve());
      server.listen({ port: 0, host: "127.0.0.1" });
      server.listen("/tmp/x.sock");
      await sql.listen(CHANNEL_ACTIVITY_TOPIC, (payload) => seen.push(payload));
      const server = setupServer(http.all("*", () => new HttpResponse(null)));
      server.listen({ onUnhandledRequest: "error" });
      function start(port = 0, hostname = "127.0.0.1") {
        return Bun.serve({ port, hostname, fetch });
      }
      const page = \`http://accounts.passkey.localhost:\${site.port}/challenge\`;
    `),
  ).toEqual([]);
});

test("a start that must differ passes only when it says why", () => {
  expect(
    problems(`
      // test-server-binding: a stock agent in its own container.
      http.createServer(handle).listen(port, "0.0.0.0");
    `),
  ).toEqual([]);
});

test("no test in this repository starts a server off 127.0.0.1 or on a fixed port", () => {
  const found = findInRepository(path.resolve(import.meta.dir, ".."));
  expect(found.map((one) => `${one.file}:${one.line} ${one.problem}`)).toEqual(
    [],
  );
});
