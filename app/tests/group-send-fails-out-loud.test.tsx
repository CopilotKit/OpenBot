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
import {
  conversationDraftKey,
  readSavedDraft,
  savedDraftKey,
} from "@/components/channels/composer/saved-draft";
import { GroupChat } from "@/components/channels/group-chat";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { GroupMessage } from "@/lib/groups";
import { deferred } from "@/lib/older-browsers";
import { setCurrentOrganization } from "@/lib/organizations/current";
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
 * A MESSAGE TO A GROUP THAT WASN'T SENT IS SAID AS A CONVERSATION WITH ONE BOT SAYS IT.
 *
 * FOUND ON STAGING E2E (build 317): once a subthread was a group, its sends went to the group's
 * messages, and a send that failed said "Couldn't reach OpenBot. Check your connection and try
 * again." as red text over the box, with no notice and no Try again, on both engines. A conversation
 * with one Bot says it as the app's notice ("How the turn ended"), with Try again sending the same
 * message once under its first id, and a refusal for good said by its code with no Try again.
 *
 * The group's requests are answered at the HTTP boundary as the server answers them; everything above
 * it is the real GroupChat and its real send.
 */

const CHANNEL = "group-1";
const ERRANDS = "errand-helper";
const BUDGET = "budget-buddy";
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

/** How the server answers each message sent to the group, in turn; then it takes them. */
type Answer = "unavailable" | "busy" | "lost" | "read-only" | "taken";
/** The server's sentence for a send it can't take for now, as the server words it. */
const CANT_NOW = "Messages can't be sent right now.";
/** Too many requests: the server's calm sentence, and when to ask again. */
const BUSY_NOW = "OpenBot is busy right now. Try again in a moment.";
let answers: Answer[] = [];
let posts: Array<{ id: string; text: string }> = [];
let messages: GroupMessage[] = [];
let originalFetch: typeof fetch;
let adding: (() => Promise<Response>) | undefined;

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
        { id: "writer", name: "Writer", avatarSeed: "writer" },
      ],
    });
    if (bots) return bots;
    if (
      adding &&
      method === "POST" &&
      url.pathname === conversationPath(CHANNEL, "/bots")
    )
      return adding();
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
      if (answer === "unavailable") return problem(503, CANT_NOW);
      if (answer === "busy") {
        const busy = problem(429, BUSY_NOW);
        busy.headers.set("Retry-After", "30");
        return busy;
      }
      if (answer === "read-only")
        return problem(
          403,
          "You can read this conversation, but not post in it.",
          "CONVERSATION_READ_ONLY",
        );
      // Taken: it is in the conversation from now on.
      messages = [...messages, line(sent.id, null, sent.text)];
      // The server took it, and its answer was lost on the way back.
      if (answer === "lost") throw new TypeError("Failed to fetch");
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
  messages = [line("m-1", null, "Morning, both of you.")];
});
afterEach(() => {
  cleanup();
  adding = undefined;
  localStorage.clear();
  queryClient.clear();
  setCurrentOrganization("default");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

async function sendFromTheBox() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.click(box);
  await user.keyboard(WORDS);
  await user.click(view.getByLabelText("Send message"));
  return { view, user, box };
}

const notice = (view: ReturnType<typeof render>) =>
  view.findByRole("group", { name: "How the turn ended" });

test("a group left while adding a tagged Bot restores just that person's unsent chip and words in the original organization", async () => {
  const started = deferred<void>();
  const release = deferred<void>();
  adding = async () => {
    started.resolve();
    await release.promise;
    return noContent();
  };
  const draw = () => {
    queryClient.setQueryData(authKeys.currentUser(), {
      id: "me",
      role: "user",
      email: "me@example.test",
    });
    queryClient.setQueryData(deploymentKeys.redesign("default"), true);
    return render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );
  };
  const view = draw();
  const user = userEvent.setup({ document });
  const box = await view.findByRole("textbox", { name: "Message the group" });
  await user.click(box);
  await user.keyboard("@Wri");
  await user.click(await view.findByRole("option", { name: /Writer/ }));
  await user.keyboard(WORDS);
  const name = conversationDraftKey(CHANNEL);
  const original = savedDraftKey(name);
  if (!original) throw new Error("No signed-in person");
  const typed = readSavedDraft(original);
  expect(typed?.segments.some((segment) => segment.type === "chip")).toBe(true);
  await user.click(view.getByLabelText("Send message"));
  await started.promise;
  await user.keyboard("And tomorrow?");
  expect(box.textContent).toContain("And tomorrow?");
  view.unmount();
  setCurrentOrganization("elsewhere");
  const other = savedDraftKey(name);
  if (!other) throw new Error("No signed-in person");
  expect(readSavedDraft(other)).toBeUndefined();
  setCurrentOrganization("default");
  release.resolve();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await settleReactWork();
  const reopened = await draw().findByRole("textbox", {
    name: "Message the group",
  });
  expect({ posts, draft: reopened.textContent }).toEqual({
    posts: [],
    draft: expect.stringContaining(WORDS),
  });
  expect(reopened.textContent).toContain("And tomorrow?");
  expect(readSavedDraft(original)?.segments[0]).toEqual(typed?.segments[0]);
});

test("a message to the group that wasn't sent says so in the notice, keeps the words, and Try again sends it once under its first id", async () => {
  answers = ["unavailable"];
  const { view, user, box } = await sendFromTheBox();

  const ended = await notice(view);
  // The server's own sentence for why, never only "wasn't sent", and never a raw status.
  expect(within(ended).getByRole("alert").textContent).toContain(CANT_NOW);
  expect(view.container.textContent ?? "").not.toMatch(/HTTP \d{3}/);
  await waitFor(() => expect(box.textContent).toBe(WORDS));
  expect(posts).toHaveLength(1);

  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(posts).toHaveLength(2));
  // The same message, under the id it first went under: never a second copy.
  expect(posts[1]).toEqual(posts[0] as { id: string; text: string });
  await waitFor(() =>
    expect(
      view.queryByRole("group", { name: "How the turn ended" }),
    ).toBeNull(),
  );
  await waitFor(() => expect(box.textContent).toBe(""));
});

test("a message refused as too many for now is said calmly in the server's words, with the words kept in the box", async () => {
  answers = ["busy"];
  const { view, box } = await sendFromTheBox();

  const ended = await notice(view);
  // A hold, not a failure: said as a status, in the server's calm words.
  expect(within(ended).getByRole("status").textContent).toContain(BUSY_NOW);
  expect(within(ended).queryByRole("alert")).toBeNull();
  expect(view.container.textContent ?? "").not.toMatch(/\b429\b|HTTP \d{3}/);
  await waitFor(() => expect(box.textContent).toBe(WORDS));
  expect(posts).toHaveLength(1);
});

test("a message the server took, whose answer was lost, is sent: no notice, the words leave the box, and nothing goes twice", async () => {
  answers = ["lost"];
  const { view, box } = await sendFromTheBox();

  await waitFor(() => expect(box.textContent).toBe(""));
  await view.findByText(WORDS);
  await settleReactWork();
  expect(view.queryByRole("group", { name: "How the turn ended" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(posts).toHaveLength(1);
});

test("a message the server refused for good is said by its code, with no Try again, and the words stay in the box", async () => {
  answers = ["read-only"];
  const { view, box } = await sendFromTheBox();

  const ended = await notice(view);
  within(ended).getByRole("alert");
  expect(within(ended).queryByRole("button", { name: "Try again" })).toBeNull();
  within(ended).getByRole("button", { name: "Dismiss" });
  await waitFor(() => expect(box.textContent).toBe(WORDS));
  expect(posts).toHaveLength(1);
});
