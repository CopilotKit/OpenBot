import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PEOPLE_IN_GROUP } from "@openbot/shared/people-actions";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { PeopleContextLine } from "@/components/shared-conversation/people-context-line";
import { PeopleLineOpener } from "@/components/shared-conversation/people-line-opener";
import { SharedPeoplePanel } from "@/components/shared-conversation/people-panel";
import { sharedConversationsQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  noContent,
  problem,
} from "./conversations-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHO IS IN A SHARED CONVERSATION, in the new design's People panel, against a server that keeps
 * the conversation's people as the API describes them (conversations.yaml): adding answers member or
 * pending, an address outside the organization is a 400, a 51st person a 409
 * CONVERSATION_PEOPLE_LIMIT; a person or a pending person is taken out by their id; the owner is
 * handed over with PUT .../owner, and the owner can't leave while anyone else is in it. Every write
 * changes what the next read of the members answers, so the panel shows what the server holds.
 */

const CHANNEL = "shared-people";
type Person = {
  userId: string;
  email: string;
  name: string;
  creator: boolean;
  status?: string;
  access?: string;
};
const PRIYA: Person = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const MARCUS: Person = {
  userId: "marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};
/** In the organization, signed in. */
const SAM = organizationMember("Sam", "sam@example.test", "member", {
  id: "sam",
});
/** Invited to the organization, not signed in yet: added as pending. */
const INVITED = "new@example.test";

let me: Person = PRIYA;
let people: Person[] = [];
/** getDeployment's sharedConversationsStart: absent as an older server answers, false while nobody else is in the organization. */
let start: boolean | undefined;
/** getDeployment's sharedConversations: whether the server takes a Bot into a plain group. */
let offered = true;
/** The conversation's `originConversationId`: a subthread of the person's own takes Bots without it. */
let origin: string | null = null;
/** A shared conversation, or a plain group as every release has had them. */
let kind: "shared" | "group" = "shared";
const writes: [string, string, unknown][] = [];
let originalFetch: typeof fetch;

const BOT_NAMES: Record<string, string> = {
  ada: "Ada",
  grace: "Grace",
  hopper: "Hopper",
};
/** The conversation's Bots, as the server holds them: POST .../bots adds one, DELETE takes it out. */
let botIds = ["ada", "grace"];

/** The transcript's lines: a Bot's reply still running keeps the transcript reading every moment. */
let running: GroupFixture["messages"] = [];

function group(): GroupFixture {
  return {
    bots: botIds.map((id) => ({ id, name: BOT_NAMES[id] ?? id })),
    people,
    messages: running,
  };
}

/** The server's side of the members' writes, as the spec answers them. */
function write(method: string, path: string, body: unknown): Response {
  writes.push([method, path, body]);
  if (method === "POST" && path === conversationPath(CHANNEL, "/members")) {
    const { email } = body as { email: string };
    if (people.length >= 50)
      return problem(
        409,
        "A conversation holds at most 50 people.",
        "CONVERSATION_PEOPLE_LIMIT",
      );
    if (email === SAM.email) {
      people = [
        ...people,
        { userId: "sam", email, name: "Sam", creator: false },
      ];
      return Response.json(
        { personId: "sam", status: "member" },
        { status: 201 },
      );
    }
    if (email === INVITED) {
      people = [
        ...people,
        {
          userId: "pending_new",
          email,
          name: email,
          creator: false,
          status: "pending",
        },
      ];
      return Response.json(
        { personId: "pending_new", status: "pending" },
        { status: 201 },
      );
    }
    return problem(
      400,
      `${email} isn't in this organization.`,
      "VALIDATION_ERROR",
    );
  }
  // addConversationBot: 201 with the Bot's id, in a group as in a shared conversation.
  if (method === "POST" && path === conversationPath(CHANNEL, "/bots")) {
    const { botId } = body as { botId: string };
    if (!botIds.includes(botId)) botIds = [...botIds, botId];
    return Response.json({ botId }, { status: 201 });
  }
  const unbot = path.match(/\/bots\/([^/]+)$/)?.[1];
  if (method === "DELETE" && unbot) {
    botIds = botIds.filter((id) => id !== decodeURIComponent(unbot));
    return noContent();
  }
  const removed = path.match(/\/members\/([^/]+)$/)?.[1];
  if (method === "DELETE" && removed) {
    const id = decodeURIComponent(removed);
    const owner = people.find((person) => person.creator);
    if (id === owner?.userId && people.length > 1)
      return problem(
        409,
        "Make someone else the owner before you leave.",
        "CONFLICT",
      );
    people = people.filter((person) => person.userId !== id);
    return noContent();
  }
  if (method === "PUT" && path === conversationPath(CHANNEL, "/owner")) {
    const { personId } = body as { personId: string };
    const next = people.find((person) => person.userId === personId);
    if (!next || next.status === "pending")
      return problem(400, "Only someone in it can own it.", "VALIDATION_ERROR");
    people = people.map((person) => ({
      ...person,
      creator: person.userId === personId,
    }));
    return Response.json({ personId });
  }
  return problem(404, "Not found.");
}

beforeAll(() => {
  // A wide window: the side panel sits beside the conversation rather than over it.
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
    const method = (init?.method ?? "GET").toUpperCase();
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "ada", name: "Ada", avatarSeed: "ada", mine: true },
        { id: "grace", name: "Grace", avatarSeed: "grace", mine: true },
        { id: "hopper", name: "Hopper", avatarSeed: "hopper", mine: true },
      ],
    });
    if (bots) return bots;
    if (method !== "GET")
      return write(
        method,
        url.pathname,
        init?.body ? JSON.parse(String(init.body)) : undefined,
      );
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: offered,
        ...(start === undefined ? {} : { sharedConversationsStart: start }),
        redesign: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: me.userId, role: "user", email: me.email },
      });
    if (url.pathname === MEMBERS_PATH) {
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      return membersResponse(
        String(input),
        [
          organizationMember("Marcus", MARCUS.email, "member", {
            id: "marcus",
          }),
          SAM,
        ].filter(
          (member) =>
            !search ||
            member.email.includes(search) ||
            (member.name ?? "").toLowerCase().includes(search),
        ),
      );
    }
    // The conversation, as the server names it: by its Bots, and titled by what it's about.
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Ada, Grace",
          summary: "Launch plan",
          botIds: ["ada", "grace"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: kind === "shared",
          originConversationId: origin,
        },
      });
    const read = answerGroupRead(url, init, CHANNEL, group());
    if (read) return read;
    return Response.json({ people: [], nextCursor: null });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  me = PRIYA;
  start = undefined;
  kind = "shared";
  botIds = ["ada", "grace"];
  running = [];
  offered = true;
  origin = null;
  writes.length = 0;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

let left = 0;
async function openPanel(as: Person, inIt: Person[]) {
  me = as;
  people = inIt;
  left = 0;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <SharedPeoplePanel
          channelId={CHANNEL}
          onLeft={() => {
            left += 1;
          }}
          shared={kind === "shared"}
        />
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("list", { name: "People" });
  return view;
}

const rowOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-person-id="${id}"]`);
const dialog = () =>
  within(document.querySelector('[role="dialog"]') as HTMLElement);
/** Tick a row of the picker, as a person presses its tickbox, and see it ticked. */
async function tick(name: string | RegExp) {
  const box = await dialog().findByRole("checkbox", { name });
  fireEvent.click(box);
  await waitFor(() => expect(box.getAttribute("aria-checked")).toBe("true"));
}
const memberWrites = () => writes.filter(([, path]) => !path.includes("/bots"));

test("the owner sees Remove beside everyone else, and nobody else sees it", async () => {
  let view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  // You first, then the others.
  expect(
    [...document.querySelectorAll("[data-person-id]")].map((row) =>
      row.getAttribute("data-person-id"),
    ),
  ).toEqual(["priya", "marcus"]);
  expect(view.getByRole("button", { name: "Remove Marcus" })).not.toBeNull();
  expect(view.queryByRole("button", { name: "Remove Priya" })).toBeNull();
  expect(rowOf("priya")?.hasAttribute("data-owner")).toBe(true);
  cleanup();
  queryClient.clear();
  view = await openPanel(MARCUS, [PRIYA, MARCUS]);
  expect(
    view.queryByRole("button", { name: /^Remove (Priya|Marcus)$/ }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: /Make owner/ })).toBeNull();
  expect(
    view.getByRole("button", { name: "Leave this conversation" }),
  ).not.toBeNull();
});

test("Remove asks first: Cancel changes nothing, Remove takes them out", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Remove Marcus" }));
  expect(
    await dialog().findByRole("heading", { name: "Remove Marcus?" }),
  ).not.toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
  expect(memberWrites()).toEqual([]);
  expect(rowOf("marcus")).not.toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Remove Marcus" }));
  fireEvent.click(await dialog().findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(rowOf("marcus")).toBeNull());
  expect(memberWrites()).toEqual([
    ["DELETE", conversationPath(CHANNEL, "/members/marcus"), undefined],
  ]);
});

test("Leave asks first, and leaving takes the person out", async () => {
  const view = await openPanel(MARCUS, [PRIYA, MARCUS]);
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  expect(
    await dialog().findByRole("heading", { name: "Leave this conversation?" }),
  ).not.toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
  expect(memberWrites()).toEqual([]);

  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  fireEvent.click(await dialog().findByRole("button", { name: "Leave" }));
  await waitFor(() => expect(left).toBe(1));
  expect(memberWrites()).toEqual([
    ["DELETE", conversationPath(CHANNEL, "/members/marcus"), undefined],
  ]);
});

test("Leave names the conversation by its title, never by its Bots", async () => {
  const view = await openPanel(MARCUS, [PRIYA, MARCUS]);
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  await dialog().findByRole("heading", { name: "Leave this conversation?" });
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "“Launch plan”",
    ),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
    "Ada",
  );
});

test("a plain group opens the same People panel, with today's rules: no owner to hand over, its starter stays, each person's address under their name", async () => {
  kind = "group";
  let view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  expect(
    document
      .querySelector('[data-slot="shared-people"]')
      ?.getAttribute("data-kind"),
  ).toBe("group");
  // Whoever started it takes others out, hands nothing over, and stays in it.
  expect(view.getByRole("button", { name: "Remove Marcus" })).not.toBeNull();
  expect(view.queryByRole("button", { name: "Make owner" })).toBeNull();
  expect(
    view.queryByRole("button", { name: "Leave this conversation" }),
  ).toBeNull();
  // Each person's address, as today's list shows it.
  expect(rowOf("marcus")?.textContent).toContain(MARCUS.email);
  // A group starts a shared conversation with everyone in it, and stays as it is.
  const start = await view.findByRole("link", {
    name: /Start a shared conversation/,
  });
  expect(start.getAttribute("href")).toContain("from=shared-people");
  // A group keeps two Bots: with two, neither is taken out, and another may be added.
  expect(
    view.queryByRole("button", { name: /^Remove (Ada|Grace)$/ }),
  ).toBeNull();
  expect(view.getByRole("button", { name: "Add a Bot" })).not.toBeNull();
  // Nobody is added to a plain group by address alone.
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  await userEvent.type(
    await dialog().findByRole("searchbox", { name: "Find someone" }),
    INVITED,
  );
  expect(
    await dialog().findByText("No matches. Try a different name."),
  ).not.toBeNull();
  expect(
    dialog().queryByRole("checkbox", { name: /added by email/ }),
  ).toBeNull();
  cleanup();
  queryClient.clear();
  // Anyone else in it may leave, and is asked first.
  view = await openPanel(MARCUS, [PRIYA, MARCUS]);
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  fireEvent.click(await dialog().findByRole("button", { name: "Leave" }));
  await waitFor(() => expect(left).toBe(1));
  expect(memberWrites()).toEqual([
    ["DELETE", conversationPath(CHANNEL, "/members/marcus"), undefined],
  ]);
});

/*
 * ADD A BOT TO A GROUP, from People in this group, as the design draws it (Add a Bot after the Bots,
 * P:18798) and as the server takes it (addConversationBot: a group, a shared conversation or the
 * person's own subthread). It was missing from plain groups, so a group started with two Bots could
 * never take a third.
 */
const botRows = () =>
  [...document.querySelectorAll('ul[aria-label="Bots"] [data-bot-id]')].map(
    (row) => row.getAttribute("data-bot-id"),
  );

test("a plain group takes another Bot from Add a Bot, lists it, and then lets its starter take one out", async () => {
  kind = "group";
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  expect(botRows()).toEqual(["ada", "grace"]);
  fireEvent.click(await view.findByRole("button", { name: "Add a Bot" }));
  expect(
    await dialog().findByRole("heading", { name: "Add a Bot" }),
  ).not.toBeNull();
  // Only Bots not in it yet are offered.
  expect(dialog().queryByRole("checkbox", { name: "Ada" })).toBeNull();
  await tick("Hopper");
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace", "hopper"]));
  expect(writes).toContainEqual([
    "POST",
    conversationPath(CHANNEL, "/bots"),
    { botId: "hopper" },
  ]);
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
  // Every Bot the person has is in it now: nothing more to add.
  expect(view.queryByRole("button", { name: "Add a Bot" })).toBeNull();
  // Three Bots: its starter may take one out, and the group keeps two.
  fireEvent.click(view.getByRole("button", { name: "Remove Hopper" }));
  fireEvent.click(await dialog().findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace"]));
});

/*
 * WHILE A BOT IS STILL ANSWERING, a person's own add or take-out shows at once. The transcript's
 * reads made while a reply streams skip the members, and a Bot's add or take-out never said the
 * members had changed, so the panel and the head kept the old Bots until the page was opened again.
 * Found on staging: a fresh group whose first Bot was still thinking.
 */
test("a plain group's Bots change at once in the panel and the head count while a Bot is still answering", async () => {
  kind = "group";
  me = PRIYA;
  people = [PRIYA, MARCUS];
  running = [
    {
      id: "thinking",
      ownerUserId: "",
      agentId: "ada",
      text: "",
      status: "running",
      createdAt: new Date().toISOString(),
    },
  ];
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <PeopleContextLine channelId={CHANNEL} onOpen={() => {}} />
          <SharedPeoplePanel
            channelId={CHANNEL}
            onLeft={() => {}}
            shared={false}
          />
        </>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "2 people · 2 Bots" });
  expect(botRows()).toEqual(["ada", "grace"]);

  fireEvent.click(await view.findByRole("button", { name: "Add a Bot" }));
  await tick("Hopper");
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace", "hopper"]));
  expect(
    view.getByRole("button", { name: "2 people · 3 Bots" }),
  ).not.toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Remove Hopper" }));
  fireEvent.click(await dialog().findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(botRows()).toEqual(["ada", "grace"]));
  expect(
    view.getByRole("button", { name: "2 people · 2 Bots" }),
  ).not.toBeNull();
});

test("where the server would refuse a Bot in a plain group, Add a Bot isn't offered; the person's own subthread takes one anyway", async () => {
  kind = "group";
  offered = false;
  let view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Add a Bot" })).toBeNull();
  cleanup();
  queryClient.clear();
  origin = "main-chat";
  view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  expect(await view.findByRole("button", { name: "Add a Bot" })).not.toBeNull();
});

test("Find someone that finds nobody says so, in the design's words", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  const find = await dialog().findByRole("searchbox", { name: "Find someone" });
  // Someone found: no such line.
  await userEvent.type(find, "sam");
  await dialog().findByRole("checkbox", { name: "Sam" });
  expect(dialog().queryByText("No matches. Try a different name.")).toBeNull();
  await userEvent.type(find, "{Escape}zelda");
  const said = await dialog().findByText("No matches. Try a different name.");
  expect(said.getAttribute("role")).toBe("status");
});

test("the owner can't leave while others are in it, and is told to make someone else the owner", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  const reason = await dialog().findByRole("alert");
  expect(reason.textContent).toContain("Make owner");
  const leave = dialog().getByRole("button", { name: "Leave" });
  expect(leave.hasAttribute("disabled")).toBe(true);
  fireEvent.click(leave);
  expect(memberWrites()).toEqual([]);
});

test("nothing the server would refuse is offered: no Make owner beside someone who only reads or hasn't signed in, and the owner alone may leave", async () => {
  const reader: Person = {
    userId: "rita",
    email: "rita@example.test",
    name: "Rita",
    creator: false,
    access: "read",
  };
  const replier: Person = { ...MARCUS, access: "read_reply" };
  const pending: Person = {
    userId: "pending_new",
    email: INVITED,
    name: INVITED,
    creator: false,
    status: "pending",
  };
  let view = await openPanel(PRIYA, [PRIYA, replier, reader, pending]);
  const makeOwner = (id: string) =>
    within(rowOf(id) as HTMLElement).queryByRole("button", {
      name: "Make owner",
    });
  // The server makes an owner only of somebody in it who can post there.
  expect(makeOwner("marcus")).not.toBeNull();
  expect(makeOwner("rita")).toBeNull();
  expect(makeOwner("pending_new")).toBeNull();
  // The owner takes anybody else out, whoever they are.
  for (const name of ["Marcus", "Rita", INVITED])
    expect(view.getByRole("button", { name: `Remove ${name}` })).not.toBeNull();
  cleanup();
  queryClient.clear();
  // Alone in it, the owner may leave, and nothing stands in the way.
  view = await openPanel(PRIYA, [PRIYA]);
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  const leave = await dialog().findByRole("button", { name: "Leave" });
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(leave.hasAttribute("disabled")).toBe(false);
  cleanup();
  queryClient.clear();
  // Somebody who only reads sees no Remove and no Make owner, only their own Leave.
  view = await openPanel(reader, [PRIYA, reader]);
  expect(
    view.queryByRole("button", { name: /^Remove (Priya|Rita)$/ }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "Make owner" })).toBeNull();
  expect(
    view.getByRole("button", { name: "Leave this conversation" }),
  ).not.toBeNull();
});

test("Make owner asks, hands it over, and the panel shows the new owner", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  // Named exactly "Make owner", as the screen guide finds it; its description says whose row.
  const makeOwner = within(rowOf("marcus") as HTMLElement).getByRole("button", {
    name: "Make owner",
    description: "Marcus",
  });
  fireEvent.click(makeOwner);
  expect(
    await dialog().findByRole("heading", { name: "Make Marcus the owner?" }),
  ).not.toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Make owner" }));
  await waitFor(() =>
    expect(rowOf("marcus")?.hasAttribute("data-owner")).toBe(true),
  );
  expect(rowOf("priya")?.hasAttribute("data-owner")).toBe(false);
  expect(memberWrites()).toEqual([
    ["PUT", conversationPath(CHANNEL, "/owner"), { personId: "marcus" }],
  ]);
  // No longer the owner: nobody to take out or hand over to, and Leave no longer refused.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Remove Marcus" })).toBeNull(),
  );
  expect(view.queryByRole("button", { name: /^Make owner/ })).toBeNull();
  fireEvent.click(
    view.getByRole("button", { name: "Leave this conversation" }),
  );
  await dialog().findByRole("heading", { name: "Leave this conversation?" });
  expect(dialog().queryByRole("alert")).toBeNull();
});

test("someone added before they signed in is listed as pending, and taken out by their id", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  await userEvent.type(
    await dialog().findByRole("searchbox", { name: "Find someone" }),
    INVITED,
  );
  await tick(`${INVITED}, added by email address`);
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  await waitFor(() => expect(rowOf("pending_new")).not.toBeNull());
  const row = rowOf("pending_new") as HTMLElement;
  expect(row.hasAttribute("data-pending")).toBe(true);
  expect(row.textContent).toContain("Hasn't signed in yet");
  // Their face is their address's first letter, in capitals.
  expect(row.querySelector('[data-slot="person-face"]')?.textContent).toBe(
    INVITED[0]?.toUpperCase(),
  );
  // Not someone to hand it to until they sign in.
  expect(within(row).queryByRole("button", { name: /^Make owner/ })).toBeNull();

  fireEvent.click(view.getByRole("button", { name: `Remove ${INVITED}` }));
  fireEvent.click(await dialog().findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(rowOf("pending_new")).toBeNull());
  expect(memberWrites()).toEqual([
    ["POST", conversationPath(CHANNEL, "/members"), { email: INVITED }],
    ["DELETE", conversationPath(CHANNEL, "/members/pending_new"), undefined],
  ]);
});

test("an address the organization doesn't know is refused in the server's words, and nobody is added", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  await userEvent.type(
    await dialog().findByRole("searchbox", { name: "Find someone" }),
    "stranger@elsewhere.test",
  );
  await tick(/stranger@elsewhere\.test/);
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "stranger@elsewhere.test",
  );
  expect(people.map((person) => person.userId)).toEqual(["priya", "marcus"]);
});

const fifty = (): Person[] => [
  PRIYA,
  ...Array.from({ length: 49 }, (_, index) => ({
    userId: `p${index}`,
    email: `p${index}@example.test`,
    name: `Person ${index}`,
    creator: false,
  })),
];

test("alone in the organization there's no Add someone; a second member brings it back", async () => {
  // The server says nobody else is in the organization (getDeployment sharedConversationsStart).
  start = false;
  let view = await openPanel(PRIYA, [PRIYA]);
  // Once the offer is read, not while it's on its way (which shows nothing either).
  await waitFor(() =>
    expect(
      queryClient.getQueryState(sharedConversationsQueryOptions().queryKey)
        ?.status,
    ).toBe("success"),
  );
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Add someone" })).toBeNull();

  // Somebody joins the organization: the next read offers adding again.
  cleanup();
  queryClient.clear();
  start = true;
  view = await openPanel(PRIYA, [PRIYA]);
  expect(
    await view.findByRole("button", { name: "Add someone" }),
  ).not.toBeNull();

  // An older server, which doesn't say: offered as before.
  cleanup();
  queryClient.clear();
  start = undefined;
  view = await openPanel(PRIYA, [PRIYA]);
  expect(
    await view.findByRole("button", { name: "Add someone" }),
  ).not.toBeNull();
});

test("at 50 people Add someone is off, and says why", async () => {
  const view = await openPanel(PRIYA, fifty());
  const add = view.getByRole("button", { name: "Add someone" });
  expect(add.hasAttribute("disabled")).toBe(true);
  const why = document.getElementById(
    add.getAttribute("aria-describedby") ?? "",
  );
  expect(why?.textContent).toContain("50");
});

test("a 409 CONVERSATION_PEOPLE_LIMIT is said in the picker, and nobody is added", async () => {
  // 49 in it as the panel read it; someone else fills the 50th place before Add is pressed.
  const view = await openPanel(PRIYA, fifty().slice(0, 49));
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  await userEvent.type(
    await dialog().findByRole("searchbox", { name: "Find someone" }),
    "sam",
  );
  await tick("Sam");
  people = fifty();
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "at most 50 people",
  );
  expect(people.some((person) => person.userId === "sam")).toBe(false);
  // The picker stays open with the choice, for the person to change.
  expect(dialog().getByRole("heading", { name: "Add someone" })).not.toBeNull();
});

test("Find someone clears with its × and with Escape, and Escape in it doesn't close the picker", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Add someone" }));
  const find = (await dialog().findByRole("searchbox", {
    name: "Find someone",
  })) as HTMLInputElement;
  await userEvent.type(find, "sam");
  fireEvent.click(dialog().getByRole("button", { name: "Clear search" }));
  await waitFor(() => expect(find.value).toBe(""));
  await userEvent.type(find, "sam{Escape}");
  await waitFor(() => expect(find.value).toBe(""));
  expect(dialog().getByRole("heading", { name: "Add someone" })).not.toBeNull();
});

test("the context line counts people and Bots and opens People in this group in the side panel; pressed again it closes", async () => {
  me = PRIYA;
  people = [PRIYA, MARCUS];
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <PeopleLineOpener channelId={CHANNEL} />
            <SidePanelHost />
          </SidePanelProvider>
        </ShellProvider>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const line = await view.findByRole("button", { name: "2 people · 2 Bots" });
  expect(line.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(line);

  const panel = await view.findByRole("complementary", {
    name: PEOPLE_IN_GROUP,
  });
  await within(panel).findByRole("list", { name: "People" });
  await waitFor(() => expect(line.getAttribute("aria-expanded")).toBe("true"));

  fireEvent.click(line);
  await waitFor(() =>
    expect(
      view.queryByRole("complementary", { name: PEOPLE_IN_GROUP }),
    ).toBeNull(),
  );
});

test("the dialog keeps the design's size, weight and shadow beside the primitive's own", async () => {
  const view = await openPanel(PRIYA, [PRIYA, MARCUS]);
  fireEvent.click(view.getByRole("button", { name: "Remove Marcus" }));
  const title = await dialog().findByRole("heading", {
    name: "Remove Marcus?",
  });
  expect(title.className.split(" ")).toEqual(
    expect.arrayContaining(["text-15", "font-[610]"]),
  );
  expect(title.className.split(" ")).not.toContain("text-base");
  const box = document.querySelector(
    '[data-slot="dialog-content"]',
  ) as HTMLElement;
  expect(box.className.split(" ")).toEqual(
    expect.arrayContaining(["shadow-dialog", "max-w-[430px]"]),
  );
  expect(box.className.split(" ")).not.toContain("shadow-2xl");
});
