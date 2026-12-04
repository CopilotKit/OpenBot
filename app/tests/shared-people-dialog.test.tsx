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
      if (url.pathname.endsWith("/bots"))
        return Response.json({ botId: "grace" }, { status: 201 });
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
  let view = await openDialog(true);
  expect(await view.findByText("In this conversation")).not.toBeNull();
  expect(
    view.getAllByRole("button", { name: /^Remove (Ada|Grace)$/ }),
  ).toHaveLength(2);
  cleanup();
  group = withBots(["ada"]);
  view = await openDialog(true);
  await view.findByText("In this conversation");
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
  await view.findByText("In this conversation");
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

test("a group that is not shared takes a person directly, and says it becomes a shared conversation", async () => {
  group = withBots(["ada", "grace"]);
  const view = await openDialog(false);
  expect(await view.findByRole("combobox")).not.toBeNull();
  expect(
    view.getByText(
      "Adding a person makes this a shared conversation. Its Bots will work for everyone here, without your own accounts or memory.",
    ),
  ).not.toBeNull();
  expect(view.queryByText("Start shared conversation")).toBeNull();
});

test("a group that is not shared takes a Bot too, without saying everyone here can ask it", async () => {
  group = withBots(["ada", "grace"]);
  const view = await openDialog(false);
  await pick(view, "ho", /Hopper/);
  expect(
    view.queryByText(
      "Everyone in this conversation will be able to ask Hopper here.",
    ),
  ).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(writes).toContainEqual([
      "POST",
      `/api/v2/organizations/default/conversations/${CHANNEL}/bots`,
    ]),
  );
  expect(await view.findByText("Hopper was added.")).not.toBeNull();
});

test("the person who started a group takes a Bot out, as long as two stay", async () => {
  group = withBots(["ada", "grace", "hopper"]);
  const three = await openDialog(false);
  expect(
    await three.findByRole("button", { name: "Remove Hopper" }),
  ).not.toBeNull();
  cleanup();
  queryClient.clear();
  group = withBots(["ada", "grace"]);
  const two = await openDialog(false);
  await two.findByText("Grace");
  expect(two.queryByRole("button", { name: "Remove Grace" })).toBeNull();
});

test("without shared conversations the dialog is unchanged", async () => {
  offered = false;
  group = withBots(["ada", "grace"]);
  const view = await openDialog(false);
  expect(await view.findByText("People in this group")).not.toBeNull();
  expect(view.queryByText("Start shared conversation")).toBeNull();
});
