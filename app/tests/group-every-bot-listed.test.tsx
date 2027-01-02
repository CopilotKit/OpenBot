import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { PeopleContextLine } from "@/components/shared-conversation/people-context-line";
import { SharedPeoplePanel } from "@/components/shared-conversation/people-panel";
import { useStartedFrom } from "@/lib/channels/started-from";
import { groupQueryOptions, namedBots } from "@/lib/groups";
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

/*
 * A GROUP LISTS EVERY BOT IN IT TO EVERYONE IN IT, and offers to use only those the reader may use.
 *
 * Found in end-to-end (1.5): a plain group held Avery's private General Assistant, Knowledge and a
 * public Bot, and Jordan, the other person in it, never saw General Assistant in People, live or after
 * a reload, and the head read "2 people · 2 Bots" with three in it, though Jordan read every reply it
 * gave. The server now lists every Bot, each with `canUse` (as the members list answers in the
 * server's own test of it); a Bot Jordan can't use is listed and counted, and offers nothing that
 * would use it: no Mention, no Remove, not named as who a message goes to. Against a server from
 * before `canUse`, which lists only the Bots the reader may use, every Bot it lists is usable.
 */

const CHANNEL = "group-every-bot";
const AVERY = {
  userId: "avery",
  email: "avery@example.test",
  name: "Avery",
  creator: true,
};
const JORDAN = {
  userId: "jordan",
  email: "jordan@example.test",
  name: "Jordan",
  creator: false,
};
/** As the server lists them to Jordan: Avery's private Bot, which only Avery may use, then two public Bots. */
const TO_JORDAN: GroupFixture["bots"] = [
  { id: "assistant", name: "General Assistant", canUse: false },
  { id: "knowledge", name: "Knowledge", canUse: true },
  { id: "research", name: "Research", canUse: true },
];
/** As a server before `canUse` listed them to Jordan: only the Bots Jordan may use. */
const OLDER_TO_JORDAN: GroupFixture["bots"] = [
  { id: "knowledge", name: "Knowledge" },
  { id: "research", name: "Research" },
];

const group: GroupFixture = {
  bots: TO_JORDAN,
  people: [AVERY, JORDAN],
  messages: [],
};
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Launch",
          botIds: ["assistant", "knowledge", "research"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: false,
        },
      });
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        redesign: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: JORDAN.userId, role: "user", email: JORDAN.email },
      });
    // Jordan's own list of Bots: the two public ones, neither Jordan's own. Never Avery's private one.
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "knowledge", name: "Knowledge", avatarSeed: "k", mine: false },
        { id: "research", name: "Research", avatarSeed: "r", mine: false },
      ],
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
    return Response.json({ people: [], nextCursor: null });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  group.bots = TO_JORDAN;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The head and the People panel, as a conversation's screen draws them, with Mention wired. */
function openPeople() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <PeopleContextLine channelId={CHANNEL} onOpen={() => {}} />
          <SharedPeoplePanel
            channelId={CHANNEL}
            onMention={() => {}}
            shared={false}
          />
        </>
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const botRow = (id: string) =>
  document.querySelector<HTMLElement>(`[data-bot-id="${id}"]`);
const botRows = () =>
  [...document.querySelectorAll("[data-bot-id]")].map((row) =>
    row.getAttribute("data-bot-id"),
  );
/** What a Bot's row offers: how many controls it holds. */
const offers = (id: string) =>
  [...(botRow(id)?.querySelectorAll("button") ?? [])].length;

test("a member sees every Bot in the group, one only another member may use too, and the head counts it, live and after a reload", async () => {
  for (const visit of ["live", "after a reload"]) {
    const view = openPeople();
    expect(
      await view.findByRole("button", { name: "2 people · 3 Bots" }),
      visit,
    ).not.toBeNull();
    expect(botRows(), visit).toEqual(["assistant", "knowledge", "research"]);
    // General Assistant is Avery's alone: listed, with nothing on its row that would use it.
    expect(offers("assistant"), visit).toBe(0);
    expect(
      view.queryByRole("button", { name: "Remove General Assistant" }),
      visit,
    ).toBeNull();
    // The Bots Jordan may use offer Mention, as every Bot did before.
    expect(offers("knowledge"), visit).toBe(1);
    expect(offers("research"), visit).toBe(1);
    cleanup();
    queryClient.clear();
  }
});

test("against a server from before canUse, every Bot it lists offers what it always did", async () => {
  group.bots = OLDER_TO_JORDAN;
  const view = openPeople();
  expect(
    await view.findByRole("button", { name: "2 people · 2 Bots" }),
  ).not.toBeNull();
  expect(botRows()).toEqual(["knowledge", "research"]);
  expect(offers("knowledge")).toBe(1);
  expect(offers("research")).toBe(1);
});

test("a shared conversation started from the group brings only the Bots the reader may bring", async () => {
  const { result } = renderHook(
    () => useStartedFrom(CHANNEL, JORDAN.userId, true),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(result.current).toBeDefined());
  expect(result.current?.botIds).toEqual(["knowledge", "research"]);
  expect(result.current?.people.map((person) => person.email)).toEqual([
    AVERY.email,
  ]);
});

/*
 * Found on staging too: for Jordan, General Assistant's answering turn read "A Bot no longer here ·
 * Thinking", since the transcript names a Bot from the same members list. Every Bot in it is listed
 * now, so its turns carry its name, finished or still thinking; "no longer here" is kept for a Bot
 * that really left.
 */
test("a member reads another member's private Bot's turns under its name, never as a Bot no longer here", async () => {
  group.messages = [
    {
      id: "m-1",
      ownerUserId: AVERY.userId,
      agentId: null,
      text: "@General Assistant what's on today?",
      status: "completed",
      createdAt: "2027-01-02T09:00:00.000Z",
    },
    {
      id: "m-1:assistant",
      ownerUserId: AVERY.userId,
      agentId: "assistant",
      text: "Two meetings and a review.",
      status: "completed",
      createdAt: "2027-01-02T09:00:10.000Z",
    },
    {
      id: "m-2:assistant",
      ownerUserId: AVERY.userId,
      agentId: "assistant",
      text: "",
      status: "running",
      createdAt: "2027-01-02T09:01:00.000Z",
    },
  ];
  try {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );
    await view.findByText("Two meetings and a review.");
    await waitFor(() =>
      expect(view.getAllByText("General Assistant").length).toBeGreaterThan(1),
    );
    expect(view.queryByText(/no longer here/i)).toBeNull();
  } finally {
    group.messages = [];
  }
});

/*
 * The server lists another member's private Bot only once it has a line in the group, so its first
 * line, read while another reply streams, comes from a Bot the members don't name yet: the members are
 * read again at once, and the line is named, never "A Bot no longer here" until the minute's read.
 */
test("a private Bot's first line, read while a reply streams, brings its name with it", async () => {
  const ask = {
    id: "m-1",
    ownerUserId: AVERY.userId,
    agentId: null,
    text: "@General Assistant @Knowledge what's on today?",
    status: "completed",
    // Just now, so the reply is still owed and the transcript reads only what is new.
    createdAt: new Date(Date.now() - 2_000).toISOString(),
  };
  const knowledgeThinking = {
    id: "m-1:knowledge",
    ownerUserId: AVERY.userId,
    agentId: "knowledge",
    text: "",
    status: "running",
    createdAt: new Date(Date.now() - 1_000).toISOString(),
  };
  // General Assistant hasn't said anything yet, so the server doesn't list it to Jordan.
  group.bots = TO_JORDAN.filter((bot) => bot.id !== "assistant");
  group.messages = [ask, knowledgeThinking];
  try {
    const options = groupQueryOptions(CHANNEL);
    const first = await queryClient.fetchQuery(options);
    expect(first.bots.map((bot) => bot.id)).toEqual(["knowledge", "research"]);

    // Its first line comes in, and the server lists it from then on.
    group.bots = TO_JORDAN;
    group.messages = [
      ask,
      knowledgeThinking,
      {
        id: "m-1:assistant",
        ownerUserId: AVERY.userId,
        agentId: "assistant",
        text: "",
        status: "running",
        createdAt: new Date().toISOString(),
      },
    ];
    const next = await queryClient.fetchQuery({ ...options, staleTime: 0 });
    expect(next.messages.map((line) => line.id)).toContain("m-1:assistant");
    expect(namedBots(next).get("assistant")).toBe("General Assistant");
  } finally {
    group.messages = [];
  }
});

test("an empty plain group names only the Bots the reader may ask as the ones that answer", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to Knowledge and Research. Every Bot answers in turn; start with @Name to ask just one.",
    ),
  ).not.toBeNull();
});
