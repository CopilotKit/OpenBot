import {
  afterEach,
  beforeEach,
  expect,
  type Mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitCore,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import { Observable } from "rxjs";
import {
  type HandoffRunInput,
  resumeHandoffTask,
} from "../src/lib/copilot/handoff-resume";

setDefaultTimeout(15_000);

/**
 * RESUME TASK NAMES THE WAIT THE AGENT HOLDS FOR THE CALL IT ANSWERS.
 *
 * Found on staging: a job's Bot asked the person to take over its browser, and the request ended
 * without a hand-back (Cancel request, or another conversation's request replaced it). Opened again,
 * the conversation offered Resume task, and Resume failed with "Thread has 1 pending interrupt(s)
 * not addressed by resume": the replayed run had stopped on the person, so the AG-UI agent held that
 * call as a pending interrupt, and the run Resume started carried the call's answer with no `resume`.
 *
 * Real: the AG-UI agent with its own check that a run addresses every wait it holds, the SDK's core
 * that starts the run (`copilotkit.runAgent`, as the conversation's Resume task calls it), and the
 * resume itself. The agent records each run's input, which is what goes to the server. The wait is
 * put on the agent the way a reopened conversation puts it there: its last run replayed, ending on an
 * interrupt that carries the server's waiting.
 */

const CALL = "call-help";
const REQUEST = "request-help";
const ASKED = "Please confirm the page looks right";

/** The take-over the server held, as a run that stops on it ends. */
const WAITING = {
  kind: "computer_handoff",
  botId: "bot-1",
  requestId: REQUEST,
  source: "model",
};

/** A call the step made, and the wait the run that stopped on it ended with. */
type Wait = {
  call: { id: string; name: string; args: Record<string, unknown> };
  interrupt: Record<string, unknown> & { id: string };
};

/** The take-over's wait, as the run that stopped on it ends. */
const TAKE_OVER: Wait = {
  call: { id: CALL, name: "computer_request_help", args: { reason: ASKED } },
  interrupt: {
    id: CALL,
    toolCallId: CALL,
    reason: "human_input",
    message: ASKED,
    metadata: { [OPENBOT_WAITING_METADATA]: WAITING },
  },
};

/**
 * A stock AG-UI agent: its first run is the replay of the run that stopped on the person, on the
 * take-over and on any other wait beside it.
 */
class Replayed extends AbstractAgent {
  inputs: RunAgentInput[] = [];
  constructor(private readonly waits: readonly Wait[] = [TAKE_OVER]) {
    super({ agentId: "general", threadId: "thread-job" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.inputs.push(input);
    const replay = this.inputs.length === 1;
    const events = [
      {
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      },
      ...(replay
        ? this.waits.flatMap(({ call }) => [
            {
              type: EventType.TOOL_CALL_START,
              toolCallId: call.id,
              toolCallName: call.name,
              parentMessageId: "assistant-1",
            },
            {
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: call.id,
              delta: JSON.stringify(call.args),
            },
            { type: EventType.TOOL_CALL_END, toolCallId: call.id },
          ])
        : []),
      {
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
        ...(replay
          ? {
              outcome: {
                type: "interrupt",
                interrupts: this.waits.map(({ interrupt }) => interrupt),
              },
            }
          : {}),
      },
    ];
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of events) subscriber.next(event as BaseEvent);
      subscriber.complete();
    });
  }
}

let fetchSpy: Mock<typeof fetch>;
beforeEach(() => {
  fetchSpy = spyOn(globalThis, "fetch");
  // The computer says the request ended without a hand-back: the person cancelled it.
  fetchSpy.mockImplementation(
    Object.assign(
      async () =>
        Response.json({
          holder: "bot",
          requested: false,
          request: {
            id: REQUEST,
            toolCallId: CALL,
            reason: ASKED,
            source: "model",
            status: "cancelled",
          },
        }),
      { preconnect: () => undefined },
    ),
  );
});
afterEach(() => fetchSpy.mockRestore());

/** The conversation opened again: its last run replayed, the agent holding the wait it stopped on. */
async function reopened(waits: readonly Wait[] = [TAKE_OVER]) {
  const agent = new Replayed(waits);
  await agent.runAgent();
  expect(agent.pendingInterrupts.map((interrupt) => interrupt.id)).toEqual(
    waits.map(({ interrupt }) => interrupt.id),
  );
  const copilotkit = new CopilotKitCore({});
  // As the conversation's Resume task runs it.
  const run = (input: HandoffRunInput) =>
    copilotkit.runAgent({ agent, ...input });
  return { agent, run };
}

test("Resume task's run names the wait the agent holds for the call, and the agent takes it", async () => {
  const { agent, run } = await reopened();
  await resumeHandoffTask(
    "bot-1",
    { requestId: REQUEST, toolCallId: CALL },
    agent,
    run,
  );
  // The replay, then the run that carries the task on: not refused before it left the browser.
  expect(agent.inputs).toHaveLength(2);
  const input = agent.inputs[1] as RunAgentInput;
  const answer = input.messages.find(
    (message) => message.role === "tool" && message.toolCallId === CALL,
  );
  expect(answer?.role).toBe("tool");
  expect(input.resume).toEqual([
    {
      interruptId: CALL,
      status: "resolved",
      payload: answer?.role === "tool" ? answer.content : undefined,
    },
  ]);
  expect(JSON.parse(String(input.resume?.[0]?.payload))).toMatchObject({
    ok: false,
    requestId: REQUEST,
    handoffStatus: "cancelled",
  });
  // The run finished without another stop: nothing waits any more.
  expect(agent.pendingInterrupts).toEqual([]);
});

/*
 * OTHER WAITS BESIDE THE TAKE-OVER ARE NEVER ANSWERED FOR THE PERSON. Before the run goes out, every
 * call with no answer gets the repair's "no result came back" text, for the model to read. That text
 * is nobody's answer to a wait: named `resolved` with it, a Bot's own question would have gone back
 * to the Bot as answered when the person never saw it.
 */

/** A wait a Bot connected by its address raised itself: an approval of one of its own tools. */
const BOTS_OWN: Wait = {
  call: { id: "call-delete", name: "delete_rows", args: { table: "orders" } },
  interrupt: {
    id: "call-delete",
    toolCallId: "call-delete",
    reason: "confirmation",
    message: "Delete 40 rows from orders?",
    responseSchema: {
      type: "object",
      properties: { approved: { type: "boolean" } },
      required: ["approved"],
    },
  },
};

/** A wait the server raised and carries on itself: a sign-in it asked the person for. */
const SERVERS: Wait = {
  call: { id: "call-sign-in", name: "ask_sign_in", args: { app: "mail" } },
  interrupt: {
    id: "call-sign-in",
    toolCallId: "call-sign-in",
    reason: "human_input",
    message: "Sign in to mail",
    metadata: {
      [OPENBOT_WAITING_METADATA]: {
        kind: "sign_in",
        botId: "bot-1",
        requestId: "sign-in-1",
      },
    },
  },
};

test("a question the Bot asked beside the take-over stays open for the person: Resume starts no run and answers nothing", async () => {
  const { agent, run } = await reopened([TAKE_OVER, BOTS_OWN]);
  const before = agent.messages;
  await expect(
    resumeHandoffTask(
      "bot-1",
      { requestId: REQUEST, toolCallId: CALL },
      agent,
      run,
    ),
  ).rejects.toThrow(Error);
  // No run: nothing went out, so the Bot's question was neither resolved nor cancelled.
  expect(agent.inputs).toHaveLength(1);
  expect(agent.pendingInterrupts.map((interrupt) => interrupt.id)).toEqual([
    CALL,
    "call-delete",
  ]);
  // The conversation is as it was: the take-over is still there to resume once the person answers.
  expect(agent.messages).toBe(before);
});

test("a wait the server carries on itself is let go, never answered with the repair's text", async () => {
  const { agent, run } = await reopened([TAKE_OVER, SERVERS]);
  await resumeHandoffTask(
    "bot-1",
    { requestId: REQUEST, toolCallId: CALL },
    agent,
    run,
  );
  expect(agent.inputs).toHaveLength(2);
  const input = agent.inputs[1] as RunAgentInput;
  // Only the take-over is named; the server's sign-in is not resolved or cancelled from here.
  expect(
    input.resume?.map(({ interruptId, status }) => [interruptId, status]),
  ).toEqual([[CALL, "resolved"]]);
  expect(agent.pendingInterrupts).toEqual([]);
});

test("a call the server already answered has nothing to resume: no run, and no failure", async () => {
  const { agent, run } = await reopened();
  // The server answered the call itself when the request ended, and that answer is in the conversation.
  agent.setMessages([
    ...agent.messages,
    {
      id: "server-answer",
      role: "tool",
      toolCallId: CALL,
      content: JSON.stringify({
        ok: false,
        requestId: REQUEST,
        handoffStatus: "interrupted",
        replaced: true,
        reason: "Another conversation asked for the computer.",
      }),
    },
  ]);
  await resumeHandoffTask(
    "bot-1",
    { requestId: REQUEST, toolCallId: CALL },
    agent,
    run,
  );
  expect(agent.inputs).toHaveLength(1);
});
