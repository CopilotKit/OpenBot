// How a container's service stops: SIGTERM is not the end of it. A real one finishes what it is
// doing first and still answers meanwhile, which on a loaded runner takes a while; `docker stop`
// waits for it (and SIGKILLs it after the grace period), so a stack that `stop.sh` says is stopped
// is stopped. The fake `docker` beside this file has to wait the same way, and this keeps it honest:
// a fake that returned at the signal would leave these answering for STOPPING_FOR.
import type { Server } from "bun";

const STOPPING_FOR = 300;

export function stopsAfterAMoment(server: Server<undefined>) {
  process.on("SIGTERM", () => {
    setTimeout(() => {
      server.stop(true);
      process.exit(0);
    }, STOPPING_FOR);
  });
}
