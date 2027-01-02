import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead, type GroupFixture } from "./conversations-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-dialog";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const MARCUS = {
  userId: "marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};
let me = PRIYA;
let offered = true;
type VisibleBot = {
  id: string;
  name: string;
  avatarSeed: string;
  mine?: boolean;
  endpoint?: string | null;
};
const VISIBLE: VisibleBot[] = [
  { id: "ada", name: "Ada", avatarSeed: "ada" },
  { id: "grace", name: "Grace", avatarSeed: "grace" },
  { id: "hopper", name: "Hopper", avatarSeed: "hopper" },
];
const NAMES: Record<string, string> = {
  ada: "Ada",
  grace: "Grace",
  hopper: "Hopper",
};
let visible = VISIBLE;
const writes: [string, string][] = [];
let group: GroupFixture;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      writes.push([method, url.pathname]);
      // The conversation's Bots change as the server changes them, so the next read says so.
      if (url.pathname.endsWith("/bots")) {
        const { botId } = JSON.parse(String(init?.body)) as { botId: string };
        if (!group.bots.some((bot) => bot.id === botId))
          group = {
            ...group,
            bots: [...group.bots, { id: botId, name: NAMES[botId] ?? botId }],
          };
        return Response.json({ botId }, { status: 201 });
      }
      const unbot = url.pathname.match(/\/bots\/([^/]+)$/)?.[1];
      if (method === "DELETE" && unbot)
        group = {
          ...group,
          bots: group.bots.filter((bot) => bot.id !== unbot),
        };
      if (url.pathname.endsWith("/members"))
        return Response.json({ personId: "usr_sam" }, { status: 201 });
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: offered,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: me.userId, role: "user", email: me.email },
      });
    if (url.pathname === MEMBERS_PATH)
      return membersResponse(String(input), [
        organizationMember("Marcus", MARCUS.email, "member", { id: "marcus" }),
        organizationMember("Sam", "sam@example.test", "member"),
      ]);
    const bots = answerBotsList(url, init, { visible });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, group);
    if (read) return read;
    return Response.json({ people: [], nextCursor: null });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  me = PRIYA;
  offered = true;
  visible = VISIBLE;
  writes.length = 0;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const withBots = (ids: string[]): GroupFixture => ({
  bots: ids.map((id) => ({ id, name: NAMES[id] ?? id })),
  people: [PRIYA, MARCUS],
  messages: [],
});
async function openDialog(shared: boolean) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <GroupPeopleButton channelId={CHANNEL} shared={shared} />
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: /2 people/ }));
  return view;
}

test("the person who started it can take a Bot out, but not the last one", async () => {
  group = withBots(["ada", "grace"]);
  const view = await openDialog(true);
  expect(await view.findByText("People in this conversation")).not.toBeNull();
  expect(
    view.getAllByRole("button", { name: /^Remove (Ada|Grace)$/ }),
  ).toHaveLength(2);
  fireEvent.click(view.getByRole("button", { name: "Remove Grace" }));
  await waitFor(() =>
    expect(writes).toEqual([
      [
        "DELETE",
        `/api/v2/organizations/default/conversations/${CHANNEL}/bots/grace`,
      ],
    ]),
  );
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Remove Grace" })).toBeNull(),
  );
  expect(await view.findByText("Ada")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Remove Ada" })).toBeNull();
});

/** Type into the invite box and pick what is offered by that name. */
async function pick(
  view: ReturnType<typeof render>,
  typed: string,
  name: RegExp,
) {
  await userEvent.type(await view.findByRole("combobox"), typed);
  fireEvent.click(await view.findByRole("option", { name }));
}

test("everyone in it is one list, people and then Bots, with one box to invite more", async () => {
  group = withBots(["ada", "grace"]);
  const view = await openDialog(true);
  await view.findByText("People in this conversation");
  const titles = [...document.querySelectorAll('[data-slot="item-title"]')].map(
    (title) => title.textContent,
  );
  expect(titles).toEqual(["You", "Marcus", "Ada", "Grace"]);
  expect(view.getByRole("combobox")).not.toBeNull();
  expect(view.getByRole("button", { name: "Invite" })).not.toBeNull();
});

test("inviting a person from the box adds them, and someone already here can't be picked", async () => {
  group = withBots(["ada"]);
  const view = await openDialog(true);
  await userEvent.type(await view.findByRole("combobox"), "a");
  const marcus = await view.findByRole("option", { name: /Marcus/ });
  expect(marcus.getAttribute("aria-disabled")).toBe("true");
  expect(marcus.textContent).toContain("In this conversation");
  fireEvent.click(await view.findByRole("option", { name: /Sam/ }));
  fireEvent.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(writes).toContainEqual([
      "POST",
      `/api/v2/organizations/default/conversations/${CHANNEL}/members`,
    ]),
  );
});

test("inviting a Bot says everyone here can ask it before it is added", async () => {
  group = withBots(["ada"]);
  const view = await openDialog(true);
  await pick(view, "gr", /Grace/);
  expect(
    await view.findByText(
      "Everyone in this conversation will be able to ask Grace here.",
    ),
  ).not.toBeNull();
  expect(writes).toEqual([]);
  fireEvent.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(
      writes.some(
        ([method, path]) => method === "POST" && path.endsWith("/bots"),
      ),
    ).toBe(true),
  );
});

/*
 * WHILE A BOT IS STILL ANSWERING, a person's own add or take-out shows at once. The transcript's
 * reads made while a reply runs skip the members, and adding or taking out a Bot never said the
 * members had changed, so the list kept the old Bots until the page was opened again.
 */
test("a Bot invited or taken out while another is still answering is listed so at once", async () => {
  group = {
    ...withBots(["ada"]),
    messages: [
      {
        id: "answering",
        ownerUserId: "",
        agentId: "ada",
        text: "",
        status: "running",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  const view = await openDialog(true);
  await view.findByText("People in this conversation");
  const titles = () =>
    [...document.querySelectorAll('[data-slot="item-title"]')].map(
      (title) => title.textContent,
    );
  expect(titles()).toEqual(["You", "Marcus", "Ada"]);

  await pick(view, "gr", /Grace/);
  fireEvent.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(titles()).toEqual(["You", "Marcus", "Ada", "Grace"]),
  );

  fireEvent.click(await view.findByRole("button", { name: "Remove Grace" }));
  await waitFor(() => expect(titles()).toEqual(["You", "Marcus", "Ada"]));
});

test("a Bot connected from outside OpenBot says so before it is invited", async () => {
  visible = [
    VISIBLE[0] as VisibleBot,
    {
      ...(VISIBLE[1] as VisibleBot),
      endpoint: "https://grace.example.test/ag-ui",
    },
  ];
  group = withBots(["ada"]);
  const view = await openDialog(true);
  await pick(view, "gr", /Grace/);
  expect(
    await view.findByText(/Grace is connected from outside OpenBot/),
  ).not.toBeNull();
});

test("a Bot's owner who did not start the conversation can take their Bot out", async () => {
  me = MARCUS;
  visible = [
    VISIBLE[0] as VisibleBot,
    { ...(VISIBLE[1] as VisibleBot), mine: true },
  ];
  group = withBots(["ada", "grace"]);
  const view = await openDialog(true);
  expect(
    await view.findByRole("button", { name: "Remove Grace" }),
  ).not.toBeNull();
  expect(view.queryByRole("button", { name: "Remove Ada" })).toBeNull();
});

/*
 * A PLAIN GROUP STAYS AS IT IS. Its People dialog is today's for everyone; a person offered shared
 * conversations also gets Start a shared conversation, which opens New conversation with this
 * group's people and Bots, as ChatGPT and Microsoft Teams start a new group chat from one.
 */
test("a plain group keeps today's dialog, and offers to start a shared conversation from it", async () => {
  group = withBots(["ada", "grace"]);
  const view = await openDialog(false);
  expect(await view.findByText("People in this group")).not.toBeNull();
  expect(view.getByText(/This group stays as it is\./)).not.toBeNull();
  const start = view.getByRole("button", { name: "Start" });
  expect(start.getAttribute("href")).toBe(`/channel/new?from=${CHANNEL}`);
  // Nothing about Bots changes in a plain group's dialog.
  expect(
    view.queryByRole("button", { name: /^Remove (Ada|Grace)$/ }),
  ).toBeNull();
});

test("without shared conversations the dialog is unchanged", async () => {
  offered = false;
  group = withBots(["ada", "grace"]);
  const view = await openDialog(false);
  expect(await view.findByText("People in this group")).not.toBeNull();
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Start" })).toBeNull();
  expect(view.queryByText(/shared conversation/i)).toBeNull();
});
