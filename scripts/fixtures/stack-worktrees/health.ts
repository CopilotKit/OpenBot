// A container's service, as the fake `docker` beside this file starts one: it listens on its
// published port and answers its health route.
const port = Number(process.argv[2]);
Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: () => new Response("ok"),
});
