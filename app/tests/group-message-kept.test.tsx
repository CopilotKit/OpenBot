import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupChat } from "@/components/channels/group-chat";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { GroupMessage } from "@/lib/groups";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { forgetThePage } from "@/lib/page-memory";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  noContent,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A MESSAGE TYPED IN A GROUP IS KEPT IN THE BROWSER UNTIL THE SERVER HAS IT, AS EVERY OTHER BOX'S IS.
 *
 * The box empties at Send. A page closed or reloaded before the server answered lost the words in a
 * group, while a conversation with one Bot kept them (kept-first-message.ts) and put them back on the
 * next opening. Now a group keeps them in the same store, under the same names: the next opening puts
 * back one the server never had, said as not sent, with Try again sending it once under its first
 * id; lets go of one the server has, with nothing said; and a send the server took keeps nothing.
 *
 * A reload is the page forgotten (`forgetThePage`) and the group drawn again over the same storage.
 * The group's requests are answered at the HTTP boundary as the server answers them; everything above
 * it is the real GroupChat, its real box and its real send.
 */

const CHANNEL = "group-kept";
const ERRANDS = "errand-helper";
const BUDGET = "budget-buddy";
const WRITER = "writer";
const WORDS = "Which errands first on Saturday?";

function line(id: string, agentId: string | null, text: string): GroupMessage {
  return {
    id,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId,
    text,
    status: "completed",
    createdAt: new Date().toISOString(),
  };
}

/**
 * How the server answers each message sent to the group, in turn; then it takes them. `gone`: the
 * page goes before any answer comes (never answered here); `gone-taken`: the same, with the server
 * holding the message.
 */
type Answer = "unavailable" | "gone" | "gone-taken" | "taken";
let answers: Answer[] = [];
let posts: Array<{ id: string; text: string }> = [];
let messages: GroupMessage[] = [];
/** How the server answers adding a Bot to the group: by default it adds it. */
let adding: (() => Promise<Response>) | undefined;
let added: string[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = init?.method ?? "GET";
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: ERRANDS, name: "Errand Helper", avatarSeed: "personal" },
        { id: BUDGET, name: "Budget Buddy", avatarSeed: BUDGET },
        { id: WRITER, name: "Writer", avatarSeed: WRITER },
      ],
    });
    if (bots) return bots;
    if (
      method === "POST" &&
      url.pathname === conversationPath(CHANNEL, "/bots")
    ) {
      added.push(String(init?.body));
      return adding ? adding() : noContent();
    }
    if (
      url.pathname === conversationPath(CHANNEL, "/messages") &&
      method === "POST"
    ) {
      const sent = JSON.parse(String(init?.body)) as {
        id: string;
        text: string;
      };
      posts.push({ id: sent.id, text: sent.text });
      const answer = answers.shift() ?? "taken";
      if (answer === "unavailable")
        return problem(503, "Messages can't be sent right now.");
      if (answer === "gone" || answer === "gone-taken") {
        if (answer === "gone-taken")
          messages = [...messages, line(sent.id, null, sent.text)];
        // The page goes before the answer comes: here, no answer ever does.
        return new Promise<Response>(() => {});
      }
      messages = [...messages, line(sent.id, null, sent.text)];
      return Response.json({ id: sent.id, queued: true }, { status: 202 });
    }
    const read = answerGroupRead(url, init, CHANNEL, {
      bots: [
        { id: ERRANDS, name: "Errand Helper" },
        { id: BUDGET, name: "Budget Buddy" },
      ],
      people: [
        { userId: "me", email: "me@example.test", name: null, creator: true },
      ],
      messages,
    });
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
beforeEach(() => {
  queryClient.clear();
  answers = [];
  posts = [];
  added = [];
  messages = [line("m-1", null, "Morning, both of you.")];
});
afterEach(() => {
  cleanup();
  adding = undefined;
  localStorage.clear();
  sessionStorage.clear();
  queryClient.clear();
  setCurrentOrganization("default");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The group opened, as the signed-in person: what is kept in the browser is theirs. */
function openTheGroup(redesign = false) {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    role: "user",
    email: "me@example.test",
  });
  // The new design's box, where a Bot tagged that isn't in the group is added first.
  if (redesign)
    queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  // The box is drawn again when words are put back in it: found afresh each time.
  const box = () => view.findByRole("textbox", { name: /^Message/ });
  return { view, box, user: userEvent.setup({ document }) };
}

async function sendFromTheBox() {
  const opened = openTheGroup();
  const box = await opened.box();
  await opened.user.click(box);
  await opened.user.keyboard(WORDS);
  await opened.user.click(opened.view.getByLabelText("Send message"));
  return opened;
}

/** The page goes, closed or reloaded, and the group is opened again over the same storage. */
function reopened(before: ReturnType<typeof openTheGroup>, redesign = false) {
  before.view.unmount();
  forgetThePage();
  queryClient.clear();
  return openTheGroup(redesign);
}

/** What the browser keeps of messages on their way, anywhere it keeps them. */
const keptOnTheirWay = () =>
  [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) =>
    key.includes("unsent"),
  );

const notice = (view: ReturnType<typeof render>) =>
  view.findByRole("group", { name: "How the turn ended" });

test("a message whose page went before the server answered is back in the box as the group opens again, said as not sent, and Try again sends it once under its first id", async () => {
  answers = ["gone"];
  const first = await sendFromTheBox();
  await waitFor(() => expect(posts).toHaveLength(1));
  await waitFor(async () => expect((await first.box()).textContent).toBe(""));

  const next = reopened(first);
  await waitFor(async () => expect((await next.box()).textContent).toBe(WORDS));
  const ended = await notice(next.view);
  expect(posts).toHaveLength(1);

  await next.user.click(
    within(ended).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(posts).toHaveLength(2));
  // The same message, under the id it first went under: the server can tell it again.
  expect(posts[1]).toEqual(posts[0] as { id: string; text: string });
  await waitFor(async () => expect((await next.box()).textContent).toBe(""));
  await waitFor(() => expect(keptOnTheirWay()).toEqual([]));
});

test("a message the server had before its page went is let go as the group opens again: nothing in the box, nothing said", async () => {
  answers = ["gone-taken"];
  const first = await sendFromTheBox();
  await waitFor(() => expect(posts).toHaveLength(1));

  const next = reopened(first);
  await next.view.findByText(WORDS);
  // Settled by its id against the lines read: the copy goes.
  await waitFor(() => expect(keptOnTheirWay()).toEqual([]));
  await settleReactWork();
  expect((await next.box()).textContent).toBe("");
  expect(
    next.view.queryByRole("group", { name: "How the turn ended" }),
  ).toBeNull();
  expect(posts).toHaveLength(1);
});

test("a message that failed is still said as not sent after a reload, its words in the box once, and Try again sends it once under its first id", async () => {
  answers = ["unavailable"];
  const first = await sendFromTheBox();
  await notice(first.view);
  await waitFor(async () =>
    expect((await first.box()).textContent).toBe(WORDS),
  );

  const next = reopened(first);
  const ended = await notice(next.view);
  // Once: the box held them already, and nothing put them in again.
  await waitFor(async () => expect((await next.box()).textContent).toBe(WORDS));
  expect(posts).toHaveLength(1);

  await next.user.click(
    within(ended).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual(posts[0] as { id: string; text: string });
  await waitFor(async () => expect((await next.box()).textContent).toBe(""));
});

/*
 * A MESSAGE THAT ADDS A BOT FIRST IS KEPT FROM THE PRESS TOO. Found in the 1.5 putback review: the
 * request adding the tagged Bot goes before the message does, and while it was out nothing kept the
 * words but the box's draft, which Send had emptied. A reload then lost them.
 */
test("a message that adds a Bot first is back in the box, said as not sent, when the page went while the Bot was being added", async () => {
  // The Bot is being added when the page goes: no answer ever comes here.
  adding = () => new Promise<Response>(() => {});
  const first = openTheGroup(true);
  const box = await first.box();
  await first.user.click(box);
  await first.user.keyboard("@Wri");
  await first.user.click(
    await first.view.findByRole("option", { name: /Writer/ }),
  );
  await first.user.keyboard(WORDS);
  await first.user.click(first.view.getByLabelText("Send message"));
  await waitFor(() => expect(added).toHaveLength(1));
  expect(posts).toEqual([]);

  const next = reopened(first, true);
  const ended = await notice(next.view);
  await waitFor(async () =>
    expect((await next.box()).textContent).toContain(WORDS),
  );
  expect(posts).toEqual([]);

  // The server adds Bots again: Try again sends the message, once.
  adding = undefined;
  await next.user.click(
    within(ended).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]?.text).toContain(WORDS);
  await waitFor(async () => expect((await next.box()).textContent).toBe(""));
  await waitFor(() => expect(keptOnTheirWay()).toEqual([]));
});

test("a message the server took keeps nothing in the browser", async () => {
  const first = await sendFromTheBox();
  await first.view.findByText(WORDS);
  await waitFor(async () => expect((await first.box()).textContent).toBe(""));
  await waitFor(() => expect(keptOnTheirWay()).toEqual([]));
  expect(posts).toHaveLength(1);
});
