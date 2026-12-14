import { expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { Observable } from "rxjs";
import { snapshotsKeepNewer } from "@/lib/copilot/snapshot-removed";

/**
 * An answer cut off when its server died, and carried on by another server, is on the page once.
 *
 * FOUND BY THE SERVER-KILLED JOURNEYS (13 Dec 2026): a server was killed while a Bot's answer
 * streamed; the other server carried the turn on, and the page joined that run. Its first snapshot
 * held the conversation without the cut-off answer, then it streamed the whole answer again under a
 * new id. The page kept the cut-off copy as "from before the run" and drew every paragraph twice.
 * AG-UI's client takes away what a snapshot leaves out (docs.ag-ui.com/concepts/events,
 * MessagesSnapshot); the page does too for a stream that never ended, and still never takes away a
 * finished message from before the run (`snapshotOver`).
 *
 * The runs are played by an AG-UI agent whose events are those the platform sent in that journey.
 */

const ASKED: Message = {
  id: "user-1",
  role: "user",
  content: "Tell me the long story.",
};
const STORY = "Chapter 1 of 2. A long road.\n\nChapter 2 of 2. The end of it.";

/** Each run plays the next list of events; a list ending in an Error is a stream cut off there. */
class Played extends AbstractAgent {
  constructor(private readonly runs: (BaseEvent | Error)[][]) {
    super({ threadId: "thread-1" });
  }
  run(_input: RunAgentInput): Observable<BaseEvent> {
    const events = this.runs.shift() ?? [];
    return new Observable<BaseEvent>((subscriber) => {
      for (const event of events) {
        if (event instanceof Error) {
          subscriber.error(event);
          return;
        }
        subscriber.next(event);
      }
      subscriber.complete();
    });
  }
}

const started = (runId: string): BaseEvent =>
  ({ type: EventType.RUN_STARTED, threadId: "thread-1", runId }) as BaseEvent;
const finished = (runId: string): BaseEvent =>
  ({ type: EventType.RUN_FINISHED, threadId: "thread-1", runId }) as BaseEvent;
const says = (messageId: string, delta: string, end = true): BaseEvent[] => [
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId,
    role: "assistant",
  } as BaseEvent,
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta } as BaseEvent,
  ...(end
    ? [{ type: EventType.TEXT_MESSAGE_END, messageId } as BaseEvent]
    : []),
];
const snapshot = (messages: Message[]): BaseEvent =>
  ({ type: EventType.MESSAGES_SNAPSHOT, messages }) as BaseEvent;

async function play(agent: AbstractAgent) {
  try {
    await agent.runAgent();
  } catch {
    // The stream cut off: the page keeps what it was shown, as it does when a server dies.
  }
}

test("a cut-off answer the carried-on run says again whole is shown once", async () => {
  const agent = new Played([
    // The killed server's run: the answer cut off part way.
    [
      started("run-a"),
      ...says("answer-a", "Chapter 1 of 2. A long", false),
      new Error("socket closed"),
    ],
    // The other server's run, joined: the conversation without the cut-off answer, then all of it.
    [
      started("run-b"),
      snapshot([ASKED]),
      ...says("answer-b", STORY),
      finished("run-b"),
    ],
  ]);
  agent.messages = [ASKED];
  const stop = snapshotsKeepNewer(agent);
  await play(agent);
  expect(agent.messages.map(({ id }) => id)).toEqual(["user-1", "answer-a"]);
  await play(agent);
  stop();
  expect(agent.messages.map(({ id }) => id)).toEqual(["user-1", "answer-b"]);
  expect(agent.messages.at(-1)?.content).toBe(STORY);
});

test("a finished answer from before a run that its snapshot leaves out still stays", async () => {
  const earlier: Message = {
    id: "answer-0",
    role: "assistant",
    content: "Done earlier.",
  };
  const agent = new Played([
    // A run carried on from the conversation as it stood before the earlier answer, which it leaves out.
    [
      started("run-c"),
      snapshot([ASKED]),
      ...says("answer-c", "And this."),
      finished("run-c"),
    ],
  ]);
  agent.messages = [ASKED, earlier];
  const stop = snapshotsKeepNewer(agent);
  await play(agent);
  stop();
  expect(agent.messages.map(({ id }) => id)).toEqual([
    "user-1",
    "answer-0",
    "answer-c",
  ]);
});
