import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import {
  FollowRunContext,
  MAX_LIVE_TURNS,
  RejoinWaitsContext,
} from "@/components/channels/use-shared-turn-streams";
import { groupKeys } from "@/lib/groups";
import type { AgUiFrameEvent } from "@/lib/live/run-reply";
import type { followRun, RunEnd } from "@/lib/live/run-stream";
import { deliverSharedLive } from "@/lib/live/shared-live";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-live";
const ADA = "ada";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};

type Line = GroupFixture["messages"][number];
const botLine = (over: Partial<Line>): Line => ({
  id: "m1:ada",
  ownerUserId: PRIYA.userId,
  agentId: ADA,
  text: "",
  status: "running",
  runId: "r1",
  createdAt: new Date().toISOString(),
  ...over,
});
let group: GroupFixture;
const withMessages = (messages: Line[]): GroupFixture => ({
  bots: [{ id: ADA, name: "Ada" }],
  people: [PRIYA],
  messages: [
    {
      id: "m1",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "go",
      status: "completed",
      createdAt: new Date().toISOString(),
    },
    ...messages,
  ],
});

/** Every join-token request's body, in order. */
const joins: unknown[] = [];
/** Every join-token request the fake server refused as nothing to join yet. */
let refusedJoins = 0;
/** Every run-status read's Bot, in order. */
const statusReads: (string | null)[] = [];
/**
 * Whether the Bot's run has begun, as the real server tells it: until it has, a join token is
 * refused (409 CONVERSATION_NOT_STARTED) and the run status says no run. Null: a server that doesn't
 * serve the run-status read (404), as the other tests here have it.
 */
let runBegun: null | { now: boolean; afterReads: number } = null;
let originalFetch: typeof fetch;

/** The fake gateway: each follow, with what it was given and how to speak as the run. */
type Followed = Parameters<typeof followRun>[0] & {
  left: boolean;
  say: (event: AgUiFrameEvent) => void;
  end: (why: RunEnd) => void;
};
let followed: Followed[] = [];
const fakeFollow: typeof followRun = (input) => {
  const entry: Followed = {
    ...input,
    left: false,
    say: (event) => act(() => input.onEvent(event)),
    end: (why) => act(() => input.onEnd(why)),
  };
  followed.push(entry);
  return () => {
    entry.left = true;
  };
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (runBegun && url.pathname === conversationPath(CHANNEL, "/run-status")) {
      statusReads.push(url.searchParams.get("botId"));
      const begun = runBegun.now;
      if (statusReads.length >= runBegun.afterReads) runBegun.now = true;
      return Response.json({
        runId: begun ? "r1" : null,
        lastRun: null,
      });
    }
    if (url.pathname === conversationPath(CHANNEL, "/join-tokens")) {
      joins.push(JSON.parse(String(init?.body ?? "{}")));
      if (runBegun && !runBegun.now) {
        refusedJoins += 1;
        return Response.json(
          {
            title: "Nothing to join yet.",
            status: 409,
            code: "CONVERSATION_NOT_STARTED",
          },
          { status: 409 },
        );
      }
      return Response.json(
        {
          joinToken: `token-${joins.length}`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          threadId: "t-ada",
          runId: null,
          realtime: {
            clientUrl: "/api/intelligence/client",
            topic: "thread:t-ada",
          },
        },
        { status: 201 },
      );
    }
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: PRIYA.userId, role: "user", email: PRIYA.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [{ id: ADA, name: "Ada", avatarSeed: ADA }],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, group);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  joins.length = 0;
  statusReads.length = 0;
  refusedJoins = 0;
  runBegun = null;
  followed = [];
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The waits between joins that hear nothing, short here: the real ones are seconds. */
const WAITS = [20, 20];

async function open() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <FollowRunContext.Provider value={fakeFollow}>
        <RejoinWaitsContext.Provider value={WAITS}>
          <GroupChat channelId={CHANNEL} shared />
        </RejoinWaitsContext.Provider>
      </FollowRunContext.Provider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.queryByText("go")).not.toBeNull());
  return view;
}

/** The transcript read's own interval, as the observer has it now. */
function refreshEvery() {
  const read = queryClient
    .getQueryCache()
    .find({ queryKey: groupKeys.detail(CHANNEL) });
  const every = read?.observers[0]?.options.refetchInterval;
  return typeof every === "function" && read ? every(read) : every;
}

const words = (delta: string, id: string): AgUiFrameEvent => ({
  type: "TEXT_MESSAGE_CONTENT",
  delta,
  metadata: { cpki_event_id: id },
});

test("a running turn streams its words as they come", async () => {
  group = withMessages([botLine({})]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  const run = followed[0] as Followed;
  run.say(words("Every ", "e1"));
  run.say(words("morning", "e2"));
  expect(view.getByText("Every morning")).not.toBeNull();
  // Streamed, the transcript is not read every second and a half for its words.
  expect(refreshEvery()).toBe(false);
});

test("a turn joined midway is drawn from its own start only", async () => {
  group = withMessages([botLine({ text: "Half of it so" })]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  const run = followed[0] as Followed;
  expect(run.runId).toBe("r1");
  expect(run.lastEventId).toBeNull();
  expect(run.topic).toBe("thread:t-ada");
  expect(run.joinToken).toBe("token-1");
  expect(run.clientUrl).toMatch(/^ws:\/\/.*\/api\/intelligence\/client$/);
  run.say(words("Half of it so far, and more", "e1"));
  expect(view.getByText("Half of it so far, and more")).not.toBeNull();
  expect(view.queryByText("Half of it so")).toBeNull();
});

test("the join asks for this Bot's turn", async () => {
  group = withMessages([botLine({})]);
  await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  expect(joins).toEqual([{ botId: ADA }]);
});

/**
 * FOUND ON STAGING (1.5, 351 and 358): a first message's line is running a moment before its Bot's
 * run begins, and a token asked for then was refused (409, logged as an error in the browser), so
 * the first turn was never followed live. The join waits on the run status, an ordinary answer.
 */
test("a first turn is joined once its Bot's run has begun, and no join is refused first", async () => {
  runBegun = { now: false, afterReads: 1 };
  group = withMessages([botLine({})]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  expect(refusedJoins).toBe(0);
  expect(joins).toEqual([{ botId: ADA }]);
  expect(statusReads.length).toBeGreaterThanOrEqual(2);
  expect(new Set(statusReads)).toEqual(new Set([ADA]));
  (followed[0] as Followed).say(words("Hello there", "e1"));
  expect(view.getByText("Hello there")).not.toBeNull();
});

/**
 * The gateway replays a run-mode join from the run's start, whatever `last_seen_event_id` says, and
 * compacts it: each message's words come as one event, under an id the page never saw. Each join
 * builds its own reply, and takes the line's place once it has caught up.
 */
test("a stream joined again after a drop replays the run from its start, and no word is drawn twice", async () => {
  group = withMessages([botLine({})]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  const first = followed[0] as Followed;
  first.say(words("Every ", "e1"));
  first.say(words("morning", "e2"));
  first.end("closed");
  await waitFor(() => expect(followed).toHaveLength(2));
  const second = followed[1] as Followed;
  expect(second.lastEventId).toBeNull();
  expect(second.joinToken).toBe("token-2");
  expect(joins).toHaveLength(2);
  // Compacted: the words so far, and what came while the socket was down, as one event.
  second.say(words("Every morning, the keeper", "e5"));
  expect(view.getByText("Every morning, the keeper")).not.toBeNull();
  second.say(words(" climbed", "e6"));
  expect(view.getByText("Every morning, the keeper climbed")).not.toBeNull();
});

test("a replay that comes in pieces keeps what was drawn until it has caught up", async () => {
  group = withMessages([botLine({})]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  const first = followed[0] as Followed;
  first.say(words("Every ", "e1"));
  first.say(words("morning", "e2"));
  first.end("closed");
  await waitFor(() => expect(followed).toHaveLength(2));
  const second = followed[1] as Followed;
  second.say(words("Every ", "e1"));
  expect(view.getByText("Every morning")).not.toBeNull();
  second.say(words("morning", "e2"));
  second.say(words(", the keeper", "e3"));
  expect(view.getByText("Every morning, the keeper")).not.toBeNull();
});

test("a stream that drops goes back to the refresh until words come again", async () => {
  group = withMessages([botLine({})]);
  await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  // Joined, nothing heard yet: the refresh goes on.
  expect(refreshEvery()).toBe(1_500);
  const first = followed[0] as Followed;
  first.say(words("Every ", "e1"));
  expect(refreshEvery()).toBe(false);
  first.end("closed");
  expect(refreshEvery()).toBe(1_500);
  await waitFor(() => expect(followed).toHaveLength(2));
  (followed[1] as Followed).say(words("Every morning", "e5"));
  expect(refreshEvery()).toBe(false);
});

test("a stream whose joins hear nothing stops asking after three, and the refresh carries the turn", async () => {
  group = withMessages([botLine({})]);
  await open();
  for (const count of [1, 2, 3]) {
    await waitFor(() => expect(followed).toHaveLength(count));
    (followed[count - 1] as Followed).end("closed");
  }
  await act(() => new Promise((done) => setTimeout(done, 150)));
  expect(followed).toHaveLength(3);
  expect(joins).toHaveLength(3);
  expect(refreshEvery()).toBe(1_500);
});

test("above four running turns the rest grow by refresh", async () => {
  group = withMessages(
    Array.from({ length: MAX_LIVE_TURNS + 1 }, (_, at) =>
      botLine({ id: `m1:bot${at}`, runId: `r${at}` }),
    ),
  );
  await open();
  await waitFor(() => expect(followed).toHaveLength(MAX_LIVE_TURNS));
  await settleReactWork();
  expect(followed).toHaveLength(MAX_LIVE_TURNS);
  // Oldest first: the newest turn is the one left to the refresh.
  expect(followed.map((one) => one.runId)).toEqual(["r0", "r1", "r2", "r3"]);
  await queryClient.refetchQueries({ queryKey: groupKeys.detail(CHANNEL) });
  expect(refreshEvery()).toBe(1_500);
});

test("a turn that is no longer running stops being followed", async () => {
  group = withMessages([botLine({})]);
  const view = await open();
  await waitFor(() => expect(followed).toHaveLength(1));
  (followed[0] as Followed).say(words("Every morning", "e1"));
  group = withMessages([
    botLine({ status: "completed", text: "Every morning, in full." }),
  ]);
  await queryClient.refetchQueries({ queryKey: groupKeys.detail(CHANNEL) });
  await waitFor(() => expect((followed[0] as Followed).left).toBe(true));
  expect(view.getByText("Every morning, in full.")).not.toBeNull();
});

test("a finished turn lists the tools it used", async () => {
  group = withMessages([
    botLine({
      status: "completed",
      text: "Here it is.",
      steps: [{ name: "lookup_weather" }],
    }),
  ]);
  const view = await open();
  const line = await view.findByText("Used 1 tool");
  fireEvent.click(line);
  await waitFor(() =>
    expect(view.queryByText(/lookup.weather/i)).not.toBeNull(),
  );
  expect(followed).toHaveLength(0);
});

test("a streamed turn is read on no timer, not even by the header's list of people", async () => {
  group = withMessages([botLine({})]);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <FollowRunContext.Provider value={fakeFollow}>
        <GroupPeopleButton channelId={CHANNEL} shared />
        <GroupChat channelId={CHANNEL} shared />
      </FollowRunContext.Provider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.queryByText("go")).not.toBeNull());
  await waitFor(() => expect(followed).toHaveLength(1));
  (followed[0] as Followed).say(words("Every ", "e1"));
  await queryClient.refetchQueries({ queryKey: groupKeys.detail(CHANNEL) });
  const read = queryClient
    .getQueryCache()
    .find({ queryKey: groupKeys.detail(CHANNEL) });
  const every = (read?.observers ?? []).map((observer) => {
    const interval = observer.options.refetchInterval;
    return typeof interval === "function" && read ? interval(read) : interval;
  });
  expect(every.length).toBeGreaterThan(1);
  expect(every.every((interval) => !interval)).toBe(true);
});

test("someone else typing shows above the box", async () => {
  group = withMessages([]);
  const view = await open();
  await settleReactWork();
  act(() =>
    deliverSharedLive({
      kind: "typing",
      conversationId: CHANNEL,
      personId: "grace",
      name: "Grace",
    }),
  );
  expect(view.getByText("Grace is typing…")).not.toBeNull();
});
