import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useMutation } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotAdminSharingSection } from "@/components/bot-admin/sharing/bot-admin-sharing-section";
import { ConversationPrivacy } from "@/components/bot-admin/sharing/conversation-privacy";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { sendGroupMessageMutationOptions } from "@/lib/groups";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList, TEAM_BOTS_PATH } from "./bots-api";
import { listedBot } from "./bots-list-server";
import {
  answerSharing,
  type SharingServer,
  sharingOff,
} from "./bot-sharing-server";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Bot Admin's sharing, through the screens a person uses: the Bot's two sharing cards and each
 * person's sharing on its page, joining a conversation it shares, reading one at Read only, and the
 * private marker. Against a server that answers as the spec says (bot-sharing-server.ts). Outside
 * Bot Admin (getDeployment's `botAdmin` not true) nothing of it is drawn and nothing of it is asked.
 */

const ME = { userId: "me", email: "me@example.test", name: "Morgan Reyes" };
const RAJ = { id: "raj", name: "Raj Patel" };
const BOT = listedBot("atlas", {
  name: "Atlas",
  mine: true,
  canManage: true,
  withheld: false,
});
const CHANNEL = "conv-q3";

let botAdmin = true;
let server: SharingServer;
let group: GroupFixture;
/** What the server says to the next message sent, when it refuses it. */
let sendRefusal: Response | undefined;
const asked: string[] = [];
let originalFetch: typeof fetch;

function freshServer(): SharingServer {
  return {
    sharing: {
      ...sharingOff(BOT.id),
      principals: [
        {
          principal: { type: "user", id: RAJ.id },
          name: RAJ.name,
          conversationLevel: null,
          learning: { teaches: true, benefits: true },
        },
      ],
    },
    manages: true,
    conversations: [
      {
        id: CHANNEL,
        title: "Q3 freight forecast",
        startedBy: { id: "dana", name: "Dana Whitfield" },
        lastMessageAt: "2026-12-16T09:30:00.000Z",
        joined: false,
        access: "read_reply",
      },
    ],
    audiences: new Map([
      [
        "conv-budget",
        {
          private: false,
          shareable: true,
          sharedBy: [{ id: BOT.id, name: "Atlas" }],
        },
      ],
    ]),
    writes: [],
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    asked.push(`${method} ${url.pathname}`);
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        botAdmin,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: ME.userId, role: "user", email: ME.email, name: ME.name },
      });
    if (url.pathname === TEAM_BOTS_PATH)
      return Response.json({ teamBots: [], nextCursor: null });
    const sharing = answerSharing(input, init, server);
    if (sharing) return sharing;
    if (
      url.pathname === conversationPath(CHANNEL, "/messages") &&
      method === "POST"
    ) {
      const refusal = sendRefusal;
      if (refusal) {
        // Lowered to Read while the conversation was open: the server says so, and lists them so.
        group = {
          ...group,
          people: group.people.map((person) =>
            person.userId === ME.userId
              ? { ...person, access: "read" }
              : person,
          ),
        };
        return refusal;
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === conversationPath(CHANNEL, "/presence"))
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({ people: [], nextCursor: null });
    if (url.pathname === conversationPath(CHANNEL, "/typing"))
      return new Response(null, { status: 204 });
    const read = answerGroupRead(input, init, CHANNEL, group);
    if (read) return read;
    const bots = answerBotsList(url, init, {
      visible: [{ id: BOT.id, name: BOT.name, avatarSeed: BOT.id }],
    });
    if (bots) return bots;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  botAdmin = true;
  sendRefusal = undefined;
  asked.length = 0;
  await settleReactWork();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A page at `/`, with the conversation route Join opens, as the app's router has it. */
function draw(page: () => React.ReactNode, at = "/") {
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: page,
  });
  const conversation = createRoute({
    getParentRoute: () => root,
    path: "/group/$channelId",
    component: () => <p>Conversation</p>,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([index, conversation]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const sharingPage = () => draw(() => <BotAdminSharingSection agent={BOT} />);
const writesTo = (suffix: string) =>
  server.writes.filter((write) => write.path.endsWith(suffix));

test("outside Bot Admin the Bot's page draws none of it, and asks nothing of it", async () => {
  server = freshServer();
  botAdmin = false;
  const { view } = sharingPage();
  await waitFor(() =>
    expect(asked.some((line) => line.endsWith("/deployment"))).toBe(true),
  );
  await settleReactWork();
  expect(view.queryByRole("switch")).toBeNull();
  expect(
    asked.filter((line) => /sharing|shared-conversations/.test(line)),
  ).toEqual([]);
});

test("turning on Share conversations saves it once, shows its gear, and sets the level for everyone with access", async () => {
  server = freshServer();
  const user = userEvent.setup({ document });
  const { view } = sharingPage();
  const conversations = await view.findByRole("switch", {
    name: "Share conversations",
  });
  expect(conversations.getAttribute("aria-checked")).toBe("false");
  // Off, it has no settings per person to open.
  expect(
    view.queryByRole("button", { name: "Conversations settings per person" }),
  ).toBeNull();

  await user.click(conversations);
  await waitFor(() =>
    expect(conversations.getAttribute("aria-checked")).toBe("true"),
  );
  expect(writesTo("/sharing")).toEqual([
    {
      method: "PATCH",
      path: "/api/v2/organizations/default/bots/atlas/sharing",
      body: { shareConversations: true },
      idempotencyKey: expect.any(String),
    },
  ]);

  await user.click(
    view.getByRole("button", { name: "Conversations settings per person" }),
  );
  const audience = await view.findByRole("radiogroup", {
    name: "Who can see conversations",
  });
  expect(
    within(audience)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-checked")),
  ).toEqual(["true", "false"]);
  await user.click(
    view.getByRole("button", { name: "Level for everyone with access" }),
  );
  await user.click(
    await view.findByRole("menuitemradio", { name: /^Read & reply/ }),
  );
  await waitFor(() =>
    expect(server.sharing.defaultConversationLevel).toBe("read_reply"),
  );
  expect(writesTo("/sharing").at(-1)?.body).toEqual({
    defaultConversationLevel: "read_reply",
  });
});

test("Bot Admin taken away while the page is open: the refused save closes the sharing screens", async () => {
  server = freshServer();
  const user = userEvent.setup({ document });
  const { view } = sharingPage();
  const conversations = await view.findByRole("switch", {
    name: "Share conversations",
  });
  // The server stops offering Bot Admin to this person; the page still shows what it read.
  botAdmin = false;
  server.offered = false;
  const deploymentReads = asked.filter((line) =>
    line.endsWith("/deployment"),
  ).length;

  await user.click(conversations);
  await waitFor(() => expect(view.queryByRole("switch")).toBeNull());
  expect(
    asked.filter((line) => line.endsWith("/deployment")).length,
  ).toBeGreaterThan(deploymentReads);
  expect(server.sharing.shareConversations).toBe(false);
});

test("a person set to No access, and their Teaches and Benefits, are saved as theirs alone", async () => {
  server = freshServer();
  server.sharing = { ...server.sharing, shareConversations: true };
  const user = userEvent.setup({ document });
  const { view } = sharingPage();
  await user.click(
    await view.findByRole("button", { name: `Sharing for ${RAJ.name}` }),
  );
  const popover = await view.findByRole("dialog");
  // Share learning is off for the whole Bot: its section says so, with nothing to tick.
  expect(within(popover).queryByRole("checkbox")).toBeNull();
  expect(popover.querySelector("[data-slot=sharing-off]")).toBeTruthy();

  await user.click(
    within(popover).getByRole("button", {
      name: `Conversations for ${RAJ.name}`,
    }),
  );
  await user.click(
    await view.findByRole("menuitemradio", { name: /^No access/ }),
  );
  await waitFor(() =>
    expect(writesTo(`/principals/user/${RAJ.id}`)).toHaveLength(1),
  );
  expect(writesTo(`/principals/user/${RAJ.id}`)[0]).toMatchObject({
    method: "PUT",
    body: { conversationLevel: "none" },
    idempotencyKey: expect.any(String),
  });

  // With Share learning on, each is a checkbox of its own.
  await act(async () => {
    server.sharing = { ...server.sharing, shareLearning: true };
    await queryClient.invalidateQueries({ queryKey: ["bot-sharing"] });
  });
  const teaches = await within(popover).findByRole("checkbox", {
    name: /^Teaches/,
  });
  const benefits = within(popover).getByRole("checkbox", { name: /^Benefits/ });
  expect(teaches.getAttribute("aria-checked")).toBe("true");
  expect(benefits.getAttribute("aria-checked")).toBe("true");
  await user.click(teaches);
  await waitFor(() =>
    expect(teaches.getAttribute("aria-checked")).toBe("false"),
  );
  expect(writesTo(`/principals/user/${RAJ.id}`).at(-1)?.body).toEqual({
    learning: { teaches: false, benefits: true },
  });
  expect(benefits.getAttribute("aria-checked")).toBe("true");
});

test("someone who can't manage the Bot gets no cards, and joins a conversation it shares with them", async () => {
  server = freshServer();
  server.manages = false;
  const user = userEvent.setup({ document });
  const { view, router } = sharingPage();
  await user.click(
    await view.findByRole("button", { name: "Join Q3 freight forecast" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/group/${CHANNEL}`),
  );
  expect(writesTo("/join")).toHaveLength(1);
  expect(view.queryByRole("switch")).toBeNull();
});

const READER = { ...ME, creator: false, access: "read" };
const STARTER = {
  userId: "dana",
  email: "dana@example.test",
  name: "Dana Whitfield",
  creator: true,
};
const sharedGroup = (me: GroupFixture["people"][number]): GroupFixture => ({
  bots: [{ id: BOT.id, name: BOT.name }],
  people: [STARTER, me],
  messages: [
    {
      id: "m1",
      ownerUserId: STARTER.userId,
      agentId: null,
      text: "Here's the forecast.",
      status: "completed",
      createdAt: "2026-12-16T09:00:00Z",
    },
  ],
});
const readOnlyLine = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-slot=read-only-composer]");
const box = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-slot=composer]");

test("at Read only, the box is a line saying so, and the people list tags them and offers no invite", async () => {
  server = freshServer();
  group = sharedGroup(READER);
  const user = userEvent.setup({ document });
  const { view } = draw(() => (
    <>
      <GroupPeopleButton channelId={CHANNEL} shared />
      <GroupChat channelId={CHANNEL} shared />
    </>
  ));
  await view.findByText("Here's the forecast.");
  await waitFor(() => expect(readOnlyLine(view)).toBeTruthy());
  expect(readOnlyLine(view)?.getAttribute("role")).toBe("note");
  expect(box(view)).toBeNull();

  await user.click(await view.findByRole("button", { name: /2 people/ }));
  const dialog = await view.findByRole("dialog");
  await waitFor(() =>
    expect(dialog.querySelectorAll("[data-slot=read-only-tag]")).toHaveLength(
      1,
    ),
  );
  expect(within(dialog).queryByRole("combobox")).toBeNull();
});

test("outside Bot Admin the same member keeps today's box", async () => {
  server = freshServer();
  botAdmin = false;
  group = sharedGroup(READER);
  const { view } = draw(() => <GroupChat channelId={CHANNEL} shared />);
  await view.findByText("Here's the forecast.");
  await waitFor(() => expect(box(view)).toBeTruthy());
  await settleReactWork();
  expect(readOnlyLine(view)).toBeNull();
});

/** The message box's own send, as the composer calls it. */
function Send() {
  const send = useMutation(
    sendGroupMessageMutationOptions(queryClient, CHANNEL),
  );
  return (
    <button
      onClick={() =>
        send.mutate({ id: "m-new", text: "Can we cut costs?", agentId: null })
      }
      type="button"
    >
      Send now
    </button>
  );
}

/*
 * LOWERED WHILE OPEN. A write refused as read only (a message here; adding someone and the other
 * shared writes take the same path, `noteSharedRefusal`) reads the members again, so the box gives
 * way to the read-only line at once rather than refusing every message after it.
 */
test("lowered to Read while it is open, the refused send turns the box into the read-only line", async () => {
  server = freshServer();
  const open = sharedGroup({ ...ME, creator: false, access: "read_reply" });
  // Atlas is answering: while it does, the members aren't read with every read of the lines.
  group = {
    ...open,
    messages: [
      ...open.messages,
      {
        id: "m1:atlas",
        ownerUserId: STARTER.userId,
        agentId: BOT.id,
        text: "",
        status: "queued",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  const user = userEvent.setup({ document });
  const { view } = draw(() => (
    <>
      <Send />
      <GroupChat channelId={CHANNEL} shared />
    </>
  ));
  await view.findByText("Here's the forecast.");
  await waitFor(() => expect(box(view)).toBeTruthy());
  sendRefusal = problem(
    403,
    "You can read this conversation, but not post in it.",
    "CONVERSATION_READ_ONLY",
  );
  await user.click(view.getByRole("button", { name: "Send now" }));
  await waitFor(() => expect(readOnlyLine(view)).toBeTruthy(), {
    timeout: 3000,
  });
  expect(box(view)).toBeNull();
});

test("the private marker: a private chat says so, and the starter keeps a shared one private", async () => {
  server = freshServer();
  const user = userEvent.setup({ document });
  const { view } = draw(() => (
    <>
      <ConversationPrivacy
        audience={{ private: true, shareable: false }}
        conversationId="conv-private"
        starter
      />
      <ConversationPrivacy
        audience={server.audiences.get("conv-budget") as never}
        conversationId="conv-budget"
        starter
      />
    </>
  ));
  const marks = await waitFor(() => {
    const found = view.container.querySelectorAll(
      "[data-slot=conversation-privacy]",
    );
    expect(found).toHaveLength(2);
    return [...found];
  });
  expect(marks.map((mark) => mark.hasAttribute("data-private"))).toEqual([
    true,
    false,
  ]);
  // Not shareable: nothing to press. Shareable and theirs: Keep private.
  expect(view.getAllByRole("button")).toHaveLength(1);
  await user.click(view.getByRole("button", { name: "Keep private" }));
  await waitFor(() =>
    expect(server.audiences.get("conv-budget")?.private).toBe(true),
  );
  expect(writesTo("/audience")[0]).toMatchObject({
    method: "PUT",
    body: { private: true },
    idempotencyKey: expect.any(String),
  });
});
