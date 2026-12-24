// A container's service, as the fake `docker` beside this file starts one: it listens on its
// published port and answers its health route. Asked to stop, it takes a moment to go, as a real
// service finishing its requests does (stopping.ts).
import { stopsAfterAMoment } from "./stopping";

const port = Number(process.argv[2]);
stopsAfterAMoment(
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: () => new Response("ok"),
  }),
);
