/**
 * LangGraph in TypeScript, as an OpenBot engine: the default for new Bots on an API key, a Gemini
 * sign-in or a ChatGPT plan. See server.ts for the surface and run.ts for the graph.
 */
import "./json-modules.ts";
import type { AddressInfo } from "node:net";
import { listenPort } from "../../shared/listen-port.ts";

// After the hook above is registered: a static import is resolved, JSON and all, before any module
// body runs, so the engine (which reaches shared/model-providers.ts) is imported once it is in place.
const { createEngine } = await import("./server.ts");
const { leaveOnSignal, leavingState, shutdownTimes } = await import(
  "./shutdown.ts"
);

// PORT=0 is any free port (a test starting it): the line below says the one it holds.
const port = listenPort(process.env.PORT, 4215, { anyPort: true });
if (!port.ok) {
  console.error(port.reason);
  process.exit(1);
}

let times: ReturnType<typeof shutdownTimes>;
try {
  times = shutdownTimes();
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const leaving = leavingState();
// 0.0.0.0: inside a container this is the container's own namespace, and Compose decides which
// host addresses it is published on.
const engine = createEngine({ leaving });
engine.listen(port.port, "0.0.0.0", () => {
  // The port it holds, which is the one asked for unless that was 0.
  const held = (engine.address() as AddressInfo).port;
  console.log(`LangGraph (TypeScript) engine listening on port ${held}`);
});

// Asked to stop, it finishes the runs it is in the middle of first (shutdown.ts).
leaveOnSignal(engine, leaving, times);
