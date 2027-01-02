/**
 * A turn that was stopped before the Bot finished says so on the phone, as the web app does: quietly, under the turn,
 * live the moment the run ends with AG-UI's `cancelled` outcome, and again when the conversation is opened, from the
 * server's record of the thread's last run, with no live event heard. The conversation's socket (../src/live-thread.ts)
 * is driven as the gateway drives it, and its events go through the same rules the conversation screen draws with
 * (../src/live-run.ts), the way mobile/app/conversation.tsx hands them on.
 */
import { beforeEach, expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import {
  asMessages,
  caughtUp,
  type LiveRuns,
  reduce,
  sentAgain,
  settle,
  stoppedBefore,
  stoppedNote,
  TURN_STOPPED,
} from "../src/live-run";
import { type LiveEvent, watchConversation } from "../src/live-thread";
import { TURN_STOPPED as SHARED_TURN_STOPPED } from "../src/shared-copy/turn-stopped";

class FakeSocket {
  static opened: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.opened.push(this);
  }
  send() {}
  close() {}
  frame(event: string, payload: unknown) {
    this.onmessage?.({
      data: JSON.stringify(["1", null, "thread:t1", event, payload]),
    });
  }
}

beforeEach(() => {
  FakeSocket.opened = [];
});

const ENDED = "2027-01-02T10:00:00.000Z";
const token = (
  runId: string | null,
  lastRun: {
    id: string;
    outcome: string | null;
    endedAt: string | null;
  } | null,
) => ({
  lastRun,
  joinToken: "jt",
  expiresAt: "2027-01-02T10:00:30.000Z",
  threadId: "t1",
  runId,
  realtime: {
    clientUrl: "/api/v2/organizations/o1/realtime",
    topic: "thread:t1",
  },
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The conversation screen's handlers, as it hands the socket's word to the runs it draws. */
function conversation(joinToken: () => Promise<ReturnType<typeof token>>) {
  let runs: LiveRuns = [];
  let replay: LiveRuns | null = null;
  const watcher = watchConversation(
    "c1",
    {
      onEvent(event, replayed) {
        if (replayed) {
          replay = reduce(replay ?? runs, event);
          return;
        }
        const ends =
          event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
        runs = ends ? settle(reduce(runs, event), []) : reduce(runs, event);
      },
      onCaughtUp(runId) {
        const drawn = new Set(runs.map((run) => run.id));
        runs = settle(caughtUp(replay ?? runs, runId, drawn), []);
        replay = null;
      },
      onLastRunStopped(runId) {
        runs = stoppedBefore(runs, runId);
      },
    },
    {
      joinToken: joinToken as never,
      open: () => new FakeSocket(),
      accessToken: async () => "access",
      clientHeaders: () => ({}),
      server: "https://api.example.test",
      inFront: () => true,
      onInFront: () => () => {},
    },
  );
  return {
    drawn: (read: ConversationMessage[] = []) => asMessages(runs, read),
    send: () => {
      runs = sentAgain(runs);
      watcher.reconnect();
    },
    watcher,
  };
}

const event = (id: string, body: Omit<LiveEvent, "metadata">): LiveEvent => ({
  ...body,
  metadata: { cpki_event_id: id },
});
const reply: ConversationMessage = {
  id: "m1",
  role: "bot",
  personId: null,
  botId: "b1",
  text: "Here is the first half",
  status: "completed",
  createdAt: ENDED,
};

/** The quiet line under a stopped turn, as the screen is handed it. */
const stopLine = (messages: ConversationMessage[]) =>
  messages.filter((message) => stoppedNote(message));

test("the words are the web app's, kept once in shared/", () => {
  expect(TURN_STOPPED).toBe(SHARED_TURN_STOPPED);
  expect(TURN_STOPPED).toBe(
    "The Bot was stopped before it finished. What it saved is shown here.",
  );
});

test("a run that ends stopped, live, draws the quiet line under what it wrote, never as a failure, until the person sends again", async () => {
  const screen = conversation(async () => token("r1", null));
  await tick();
  await tick();
  const [socket] = FakeSocket.opened;
  socket.onopen?.();
  socket.frame("replay_complete", { thread_id: "t1" });
  socket.frame(
    "ag_ui_event",
    event("e1", { type: "RUN_STARTED", runId: "r1" }),
  );
  socket.frame(
    "ag_ui_event",
    event("e2", {
      type: "TEXT_MESSAGE_CONTENT",
      runId: "r1",
      messageId: "m1",
      role: "assistant",
      delta: "Here is the first half",
    }),
  );
  socket.frame(
    "ag_ui_event",
    event("e3", {
      type: "RUN_FINISHED",
      runId: "r1",
      outcome: { type: "cancelled" },
    }),
  );
  // Live: under the words it wrote, newest first.
  const live = screen.drawn();
  expect(live.map((message) => message.id)).toEqual(["stopped:r1", "m1"]);
  expect(stopLine(live)).toEqual([
    expect.objectContaining({ text: TURN_STOPPED, status: "completed" }),
  ]);
  // Once the messages hold the reply, the line stays under it, alone.
  const read = screen.drawn([reply]);
  expect(read.map((message) => message.id)).toEqual(["stopped:r1"]);
  expect(read.some((message) => message.status === "failed")).toBe(false);
  // The person's next message puts it away.
  screen.send();
  expect(screen.drawn([reply])).toEqual([]);
  screen.watcher.stop();
});

test("a run that finishes whole says nothing of a stop", async () => {
  const screen = conversation(async () => token("r1", null));
  await tick();
  await tick();
  const [socket] = FakeSocket.opened;
  socket.onopen?.();
  socket.frame("replay_complete", { thread_id: "t1" });
  socket.frame(
    "ag_ui_event",
    event("e1", { type: "RUN_STARTED", runId: "r1" }),
  );
  socket.frame(
    "ag_ui_event",
    event("e2", {
      type: "RUN_FINISHED",
      runId: "r1",
      outcome: { type: "success" },
    }),
  );
  expect(stopLine(screen.drawn([reply]))).toEqual([]);
  screen.watcher.stop();
});

test("a conversation opened after its last run was stopped draws the same line, with no live event heard", async () => {
  const screen = conversation(async () =>
    token(null, { id: "r1", outcome: "cancelled", endedAt: ENDED }),
  );
  await tick();
  await tick();
  // Nothing has come over the socket.
  expect(FakeSocket.opened[0]?.onmessage).not.toBeNull();
  expect(screen.drawn([reply])).toEqual([
    expect.objectContaining({
      id: "stopped:r1",
      text: TURN_STOPPED,
      status: "completed",
    }),
  ]);
  // The replay of that same run, heard afterwards, leaves one line.
  const [socket] = FakeSocket.opened;
  socket.onopen?.();
  socket.frame(
    "ag_ui_event",
    event("e1", { type: "RUN_STARTED", runId: "r1" }),
  );
  socket.frame(
    "ag_ui_event",
    event("e2", {
      type: "RUN_FINISHED",
      runId: "r1",
      outcome: { type: "cancelled" },
    }),
  );
  socket.frame("replay_complete", { thread_id: "t1" });
  expect(stopLine(screen.drawn([reply]))).toHaveLength(1);
  // A new run puts it away: only the last run's ending is said.
  socket.frame(
    "ag_ui_event",
    event("e3", { type: "RUN_STARTED", runId: "r2" }),
  );
  expect(stopLine(screen.drawn([reply]))).toEqual([]);
  screen.watcher.stop();
});

test("a stop the server keeps says nothing while another run is going, or after the person sent again", async () => {
  const going = conversation(async () =>
    token("r2", { id: "r1", outcome: "cancelled", endedAt: ENDED }),
  );
  await tick();
  await tick();
  expect(stopLine(going.drawn([reply]))).toEqual([]);
  going.watcher.stop();
  // A token asked for before the person's message speaks of a run it has put away.
  let answer: (value: ReturnType<typeof token>) => void = () => {};
  const sent = conversation(() => new Promise((resolve) => (answer = resolve)));
  await tick();
  sent.send();
  answer(token(null, { id: "r1", outcome: "cancelled", endedAt: ENDED }));
  await tick();
  await tick();
  expect(stopLine(sent.drawn([reply]))).toEqual([]);
  sent.watcher.stop();
});
