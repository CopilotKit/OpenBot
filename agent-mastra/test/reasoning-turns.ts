/**
 * Two turns of a Mastra Bot, carried exactly as OpenBot carries them: this Bot's own Mastra server,
 * dialled through `@ag-ui/mastra` (`getRemoteAgents` over `@mastra/client-js`, as OpenBot's server
 * dials a Mastra Bot), each run's events applied to the thread by `@ag-ui/client` itself, the
 * calls' results added, and the next run sent that thread. The first turn is a tool job of several
 * steps; the second turn is one question more on the thread the first left.
 *
 * Run as a child process (index.ts reads its provider from the environment at import), with
 * `TURN_TOKEN` the server token and, behind OpenBot's model gateway, `TURN_ROUTE` the run's route.
 * Prints the two threads as one line of JSON.
 */
import type { Message } from "@ag-ui/client";
import { getRemoteAgents } from "@ag-ui/mastra";
import { createHonoServer } from "@mastra/deployer/server";
import { MastraClient } from "@mastra/client-js";
import { mastra } from "../src/mastra/index.ts";

const TOOL = {
  name: "read_record",
  description: "Read one record of the ledger by its id.",
  parameters: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
  },
};

const app = await createHonoServer(mastra, { browserStream: false });
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  fetch: app.fetch,
});
try {
  const client = new MastraClient({
    baseUrl: server.url.origin,
    headers: { "x-openbot-agent-token": process.env.TURN_TOKEN ?? "" },
  });
  const agents = await getRemoteAgents({
    mastraClient: client as never,
    resourceId: "bot",
  });
  const listed = agents.openbot;
  if (!listed) throw new Error("the Mastra server serves no openbot agent");
  const agent = listed;
  agent.threadId = "thread-1";
  const context = process.env.TURN_ROUTE
    ? [{ description: "OpenBot model route", value: process.env.TURN_ROUTE }]
    : [];

  /** One turn from `messages`: run, answer the calls left, run again, until a run leaves none. */
  async function turn(messages: Message[], name: string): Promise<Message[]> {
    let thread = messages;
    for (let step = 0; step < 10; step += 1) {
      agent.setMessages(thread);
      await agent.runAgent({
        runId: `${name}-${step}`,
        tools: [TOOL],
        context,
      });
      thread = structuredClone(agent.messages);
      const answered = new Set(
        thread.flatMap((message) =>
          message.role === "tool" ? [message.toolCallId] : [],
        ),
      );
      const pending = thread.flatMap((message) =>
        message.role === "assistant"
          ? (message.toolCalls ?? []).filter((call) => !answered.has(call.id))
          : [],
      );
      if (pending.length === 0) return thread;
      thread = [
        ...thread,
        ...pending.map(
          (call): Message => ({
            id: `result-${call.id}`,
            role: "tool",
            toolCallId: call.id,
            // A different amount for each record, the same on every run.
            content: JSON.stringify({
              record: call.function.arguments,
              amount:
                3 +
                ([...call.function.arguments].reduce(
                  (sum, character) => sum + character.charCodeAt(0),
                  0,
                ) %
                  11),
            }),
          }),
        ),
      ];
    }
    throw new Error("the turn never ended");
  }

  // A thread another Bot left (`TURN_FROM`, as JSON), carried on by this one: its next turn only.
  if (process.env.TURN_FROM) {
    const from = JSON.parse(process.env.TURN_FROM) as Message[];
    const next = await turn(
      [...from, { id: "u9", role: "user", content: "And the total?" }],
      "turn-from",
    );
    console.log(JSON.stringify({ first: from, second: next }));
    process.exit(0);
  }
  const first = await turn(
    [
      {
        id: "u1",
        role: "user",
        content: process.env.TURN_PROMPT || "Read the ledger.",
      },
    ],
    "turn-1",
  );
  const second = await turn(
    [...first, { id: "u2", role: "user", content: "And the total?" }],
    "turn-2",
  );
  console.log(JSON.stringify({ first, second }));
} finally {
  await server.stop(true);
}
