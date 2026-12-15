/**
 * CopilotKit's own stock agent (`BuiltInAgent`, from @copilotkit/runtime), served over AG-UI on
 * 127.0.0.1: an AG-UI agent that knows nothing about OpenBot, runnable with the repository's own
 * dependencies, so the CI test can drive the whole harness without Python or the engine installed.
 * It passes the run's system messages to its model (`forwardSystemMessages`) and takes one model
 * step per run: a tool call ends the run, as OpenBot's tools are meant to.
 */
import type { RunAgentInput } from "@ag-ui/core";
import { fromRuntime, REPO } from "./from-app";

type Runtime = {
  BuiltInAgent: new (
    config: Record<string, unknown>,
  ) => {
    run(input: RunAgentInput): {
      subscribe(observer: {
        next: (event: unknown) => void;
        error: (error: unknown) => void;
        complete: () => void;
      }): unknown;
    };
  };
};

const { BuiltInAgent } = (await import(
  Bun.resolveSync("@copilotkit/runtime/v2", REPO)
)) as Runtime;
const { createOpenAI } =
  await fromRuntime<typeof import("@ai-sdk/openai")>("@ai-sdk/openai");

/** Serves the agent with its model at `modelUrl` (an OpenAI-compatible base address). */
export function serveBuiltInAgent(modelUrl: string) {
  const model = createOpenAI({
    apiKey: "scripted",
    baseURL: `${modelUrl.replace(/\/$/, "")}/v1`,
  }).chat("gpt-5.5");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      const agent = new BuiltInAgent({
        model,
        forwardSystemMessages: true,
        maxSteps: 1,
      });
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          agent.run(input).subscribe({
            next: (event) =>
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
              ),
            error: (error) => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: "RUN_ERROR", message: String((error as Error)?.message ?? error) })}\n\n`,
                ),
              );
              controller.close();
            },
            complete: () => controller.close(),
          });
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/`,
    stop: () => server.stop(true),
  };
}
