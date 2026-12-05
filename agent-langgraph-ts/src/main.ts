/**
 * LangGraph in TypeScript, as an OpenBot engine: the default for new Bots on an API key, a Gemini
 * sign-in or a ChatGPT plan. See server.ts for the surface and run.ts for the graph.
 */
import "./json-modules.ts";
import { listenPort } from "../../shared/listen-port.ts";

// After the hook above is registered: a static import is resolved, JSON and all, before any module
// body runs, so the engine (which reaches shared/model-providers.ts) is imported once it is in place.
const { createEngine } = await import("./server.ts");
const { leaveOnSignal, leavingState, shutdownTimes } = await import(
  "./shutdown.ts"
);

const port = listenPort(process.env.PORT, 4215);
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
  console.log(`LangGraph (TypeScript) engine listening on ${port.port}`);
});

// Asked to stop, it finishes the runs it is in the middle of first (shutdown.ts).
leaveOnSignal(engine, leaving, times);
