import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forgetFirstLooks } from "@/components/chief-of-staff/sees-more";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { queryClient } from "@/query-client";
import { Route as ChiefOfStaffRoute } from "@/routes/_authed/settings/chief-of-staff";
import { Route as InstructionsRoute } from "@/routes/_authed/settings/chief-of-staff_.instructions";
import { answerBotsList, problemResponse, sentRequest } from "./bots-api";
import { ORGANIZATION_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The Chief of Staff in Settings: set up from a list of every Bot the person uses, each switched on
 * and reporting to it, then opening its conversation, where its first look runs live. Once set up,
 * its page: the Bots it covers, changed at once, what it closed, and its instructions, with their
 * history and a way back to the default. While proactivity is off it says who turned it off.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
  forgetFirstLooks();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BASE = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;

const COVERAGE = [
  {
    botId: "sales",
    name: "Sales",
    owned: true,
    lastUsedAt: "2026-12-06T10:00:00Z",
    enabled: true,
    route: "reports",
    proactive: true,
  },
  {
    botId: "support",
    name: "Support",
    owned: false,
    lastUsedAt: null,
    enabled: true,
    route: "reports",
    proactive: false,
  },
];

const SET_UP = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: "2026-12-07T09:00:00Z",
  lastRun: null,
  // Its next look; null while proactivity is off for the person.
  nextSweepAt: "2026-12-08T15:00:00Z" as string | null,
  // Every hour, as the person chose (the default is every 4 hours). A server from before schedules sends none.
  intervalMinutes: 60 as number | undefined,
  covered: 2,
};

/** The Chief of Staff as a server from before schedules answers it: no `intervalMinutes`. */
const { intervalMinutes: _never, ...BEFORE_SCHEDULES } = SET_UP;

const INSTRUCTIONS_V2 = {
  text: "Raise only what needs a decision today.",
  version: 2,
  source: "edited",
  isDefault: false,
  createdAt: "2026-12-07T10:00:00Z",
};

const DEFAULT_TEXT =
  "Start every detail with Decision, Action, or For information.";

/**
 * The Chief of Staff as a server that reads the person's apps answers it: every person allowed
 * proactivity has one (a read made it), not paused, OpenBot's own, and it has looked.
 */
const SEES_MORE = {
  ...SET_UP,
  apps: 2,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

const APPS = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  { appId: "slack", name: "Slack", enabled: true, needsReconnect: true },
];

type Server = {
  state: {
    chiefOfStaff:
      | typeof SET_UP
      | typeof BEFORE_SCHEDULES
      | (typeof SEES_MORE & { builtIn: boolean })
      | null;
    off: string | null;
  };
  setUp?: () => Response;
  closed?: unknown[];
};

/** The server, as the API answers, and every write the app sent to it. */
function serving(server: Server) {
  const writes: ReturnType<typeof sentRequest>[] = [];
  const reads: string[] = [];
  let coverage = COVERAGE.map((bot) => ({ ...bot }));
  let apps = APPS.map((app) => ({ ...app }));
  let instructions = { ...INSTRUCTIONS_V2 };
  const versions = [
    { ...INSTRUCTIONS_V2 },
    {
      text: DEFAULT_TEXT,
      version: 1,
      source: "default",
      createdAt: "2026-12-07T09:00:00Z",
    },
  ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = pathOf(input);
    if (sent.method !== "GET") writes.push(sent);
    else reads.push(path);
    const bots = answerBotsList(input, init, {
      visible: [
        ...COVERAGE.map((bot) => ({
          id: bot.botId,
          name: bot.name,
          avatarSeed: `${bot.botId}-seed`,
          mine: bot.owned,
          systemOwned: false,
        })),
        // OpenBot's own Chief of Staff, which the chooser offers as "OpenBot's own".
        {
          id: "cos",
          name: "Chief of Staff",
          avatarSeed: "cos-seed",
          mine: true,
          systemOwned: false,
        },
      ],
    });
    if (bots) return bots;
    if (path === BASE && sent.method === "PATCH") {
      const { paused } = sent.body as { paused: boolean };
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...(server.state.chiefOfStaff as typeof SEES_MORE),
          paused,
          nextSweepAt: paused ? null : SET_UP.nextSweepAt,
        },
      };
      return Response.json(server.state);
    }
    if (path === BASE) return Response.json(server.state);
    if (path === `${BASE}/bot` && sent.method === "PUT") {
      const { botId } = sent.body as { botId: string | null };
      const chosen = COVERAGE.find((bot) => bot.botId === botId);
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...(server.state.chiefOfStaff as typeof SEES_MORE),
          botId: chosen?.botId ?? "cos",
          name: chosen?.name ?? "Chief of Staff",
          builtIn: !chosen,
        },
      };
      return Response.json(server.state);
    }
    if (path === `${BASE}/apps` && sent.method === "GET")
      return Response.json({ apps, nextCursor: null });
    if (path === `${BASE}/apps` && sent.method === "PATCH") {
      const [change] = (sent.body as { apps: { appId: string }[] }).apps;
      apps = apps.map((app) =>
        app.appId === change?.appId ? { ...app, ...change } : app,
      );
      return Response.json({ apps });
    }
    if (path === `${BASE}/set-up`)
      return (
        server.setUp?.() ??
        Response.json({
          chiefOfStaff:
            server.state.chiefOfStaff &&
            "hasLooked" in server.state.chiefOfStaff
              ? server.state.chiefOfStaff
              : SET_UP,
          off: null,
        })
      );
    if (path === `${BASE}/schedule` && sent.method === "PATCH") {
      // As the server does: the Chief of Staff on its new schedule, its next look brought forward.
      const { intervalMinutes } = sent.body as { intervalMinutes: number };
      server.state = {
        ...server.state,
        chiefOfStaff: server.state.chiefOfStaff && {
          ...server.state.chiefOfStaff,
          intervalMinutes,
        },
      };
      return Response.json(server.state);
    }
    if (path === `${BASE}/coverage` && sent.method === "GET")
      return Response.json({ coverage, nextCursor: null });
    if (path === `${BASE}/coverage` && sent.method === "PATCH") {
      const [change] = (sent.body as { bots: { botId: string }[] }).bots;
      coverage = coverage.map((bot) =>
        bot.botId === change?.botId ? { ...bot, ...change } : bot,
      );
      return Response.json({ coverage });
    }
    if (path === `${BASE}/instructions` && sent.method === "GET")
      return Response.json(instructions);
    if (path === `${BASE}/instructions` && sent.method === "PUT") {
      instructions = {
        text: (sent.body as { text: string }).text,
        version: instructions.version + 1,
        source: "edited",
        isDefault: false,
        createdAt: "2026-12-07T11:00:00Z",
      };
      return Response.json(instructions);
    }
    if (path === `${BASE}/instructions/reset`) {
      instructions = {
        text: DEFAULT_TEXT,
        version: instructions.version + 1,
        source: "reset",
        isDefault: true,
        createdAt: "2026-12-07T12:00:00Z",
      };
      return Response.json(instructions);
    }
    if (path === `${BASE}/instructions/versions`)
      return Response.json({ versions, nextCursor: null });
    if (path === `${BASE}/closed-items`)
      return Response.json({ items: server.closed ?? [], nextCursor: null });
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  // Every write, and the paths it read.
  return Object.assign(writes, { reads });
}

function Conversation() {
  const { channelId } = useParams({ strict: false });
  return <p>Conversation {channelId}</p>;
}

/** The app's Chief of Staff routes, opened at `at`. */
function drawn(at: string) {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/settings/chief-of-staff",
    component: ChiefOfStaffRoute.options.component,
  });
  const instructions = createRoute({
    getParentRoute: () => root,
    path: "/settings/chief-of-staff/instructions",
    component: InstructionsRoute.options.component,
  });
  const notifications = createRoute({
    getParentRoute: () => root,
    path: "/settings/notifications",
    component: () => <ChiefOfStaffSection />,
  });
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: Conversation,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, instructions, notifications, channel]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const switchFor = (view: ReturnType<typeof render>, name: string) =>
  view.getByRole("switch", { name: `Cover ${name}` });

test("setup lists every Bot, switched on and reporting; Set up sends the changes and opens its conversation", async () => {
  const writes = serving({ state: { chiefOfStaff: null, off: null } });
  const { view, router } = drawn("/settings/chief-of-staff");
  expect(await view.findByText("Sales")).toBeTruthy();
  expect(view.getByText("Support")).toBeTruthy();
  expect(
    view.getByText("New Bots you start using join switched on."),
  ).toBeTruthy();
  // A Bot with Proactivity of its own says so.
  expect(view.getAllByText("Proactivity on")).toHaveLength(1);
  expect(switchFor(view, "Sales").getAttribute("aria-checked")).toBe("true");
  expect(switchFor(view, "Support").getAttribute("aria-checked")).toBe("true");
  expect(view.getAllByText("Reports to Chief of Staff")).toHaveLength(2);

  const user = userEvent.setup({ document });
  await user.click(switchFor(view, "Support"));
  expect(switchFor(view, "Support").getAttribute("aria-checked")).toBe("false");
  await user.click(view.getByRole("combobox", { name: "Where Sales reports" }));
  await user.click(
    await view.findByRole("option", { name: "Reaches me directly" }),
  );
  // Nothing is sent until Set up.
  expect(writes).toHaveLength(0);

  await user.click(view.getByRole("button", { name: "Set up" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.method).toBe("POST");
  expect(writes[0]?.path).toBe(`${BASE}/set-up`);
  expect(writes[0]?.key).toBeTruthy();
  const body = writes[0]?.body as { coverage: unknown[] };
  expect(body.coverage).toHaveLength(2);
  expect(body.coverage).toContainEqual({ botId: "support", enabled: false });
  expect(body.coverage).toContainEqual({ botId: "sales", route: "direct" });

  // It opens the conversation its first look runs in.
  expect(await view.findByText("Conversation conv_cos")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/channel/conv_cos");
});

test("Set up with nothing changed sends no coverage: every Bot as offered", async () => {
  const writes = serving({ state: { chiefOfStaff: null, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  await view.findByText("Sales");
  // A switch turned off and back on again is no change.
  fireEvent.click(switchFor(view, "Sales"));
  fireEvent.click(switchFor(view, "Sales"));
  // Every 4 hours, as offered: what the server does when no schedule is sent.
  expect(
    view.getByRole("combobox", { name: "How often it looks" }).textContent,
  ).toBe("Every 4 hours");
  fireEvent.click(view.getByRole("button", { name: "Set up" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({});
  expect(await view.findByText("Conversation conv_cos")).toBeTruthy();
});

test("setup sends the schedule the person picked, every hour included, and the Bots it covers with it", async () => {
  const writes = serving({ state: { chiefOfStaff: null, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  await view.findByText("Sales");
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("combobox", { name: "How often it looks" }));
  // Hourly is still a choice: picked, it is sent, or the server would put it on every 4 hours.
  await user.click(await view.findByRole("option", { name: "Every hour" }));
  expect(
    view.getByRole("combobox", { name: "How often it looks" }).textContent,
  ).toBe("Every hour");
  // Nothing is sent until Set up.
  expect(writes).toHaveLength(0);
  await user.click(view.getByRole("button", { name: "Set up" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "POST",
    path: `${BASE}/set-up`,
    body: { intervalMinutes: 60 },
  });
  expect(await view.findByText("Conversation conv_cos")).toBeTruthy();
});

test("while an admin has proactivity off, setup says so and nothing can be changed", async () => {
  const writes = serving({ state: { chiefOfStaff: null, off: "admin" } });
  const { view } = drawn("/settings/chief-of-staff");
  expect(
    await view.findByText("Your admin turned off proactivity for you."),
  ).toBeTruthy();
  await view.findByText("Sales");
  expect(
    view.getByRole("button", { name: "Set up" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(switchFor(view, "Sales").hasAttribute("data-disabled")).toBe(true);
  // No Bot of theirs looks while it is off, so none says Proactivity on under the notice.
  expect(view.queryByText("Proactivity on")).toBeNull();
  // The admin's choice is theirs: no way to it from here.
  expect(view.queryByRole("button", { name: "Notifications" })).toBeNull();
  expect(writes).toHaveLength(0);
});

test("while the person has proactivity off, setup says so and links to where they turn it on", async () => {
  serving({ state: { chiefOfStaff: null, off: "person" } });
  const { view } = drawn("/settings/chief-of-staff");
  expect(await view.findByText("You turned off proactivity.")).toBeTruthy();
  await view.findByText("Sales");
  expect(view.queryByText("Proactivity on")).toBeNull();
  // A Button drawn as a link, as every such button in the app is.
  const link = view.getByRole("button", { name: "Notifications" });
  expect(link.getAttribute("href")).toBe("/settings/notifications");
});

test("a refused setup says the server's own sentence", async () => {
  serving({
    state: { chiefOfStaff: null, off: null },
    setUp: () =>
      problemResponse(403, "Your admin turned off proactivity for you."),
  });
  const { view } = drawn("/settings/chief-of-staff");
  await view.findByText("Sales");
  fireEvent.click(view.getByRole("button", { name: "Set up" }));
  expect(
    await view.findByText("Your admin turned off proactivity for you."),
  ).toBeTruthy();
});

test("once set up, its page links its conversation, says when it looks next, and changes cover at once", async () => {
  const writes = serving({
    state: { chiefOfStaff: SET_UP, off: null },
    closed: [
      {
        item: {
          id: "item_1",
          botId: "sales",
          checkInId: "chk_sales",
          title: "Renewal for Acme is due Friday",
          detail: "Rosa asked for the signed renewal by Friday.",
          sourceApp: null,
          sourceRef: null,
          sourceLink: null,
          status: "superseded",
          pingId: null,
          deliveredAt: null,
          resolvedAt: null,
          createdAt: "2026-12-07T08:00:00Z",
        },
        outcome: "raised",
        raisedAsItemId: "item_9",
        closedAt: "2026-12-07T09:00:00Z",
      },
      {
        item: {
          id: "item_2",
          botId: "support",
          checkInId: "chk_support",
          title: "A ticket was closed",
          detail: "Nothing to do.",
          sourceApp: null,
          sourceRef: null,
          sourceLink: null,
          status: "superseded",
          pingId: null,
          deliveredAt: null,
          resolvedAt: null,
          createdAt: "2026-12-07T08:00:00Z",
        },
        outcome: "held",
        raisedAsItemId: null,
        closedAt: "2026-12-07T09:00:00Z",
      },
    ],
  });
  const { view } = drawn("/settings/chief-of-staff");
  const open = await view.findByRole("button", { name: /Open conversation/ });
  expect(open.getAttribute("href")).toBe("/channel/conv_cos");
  expect(view.getByText("Next look")).toBeTruthy();
  expect(
    view.getByText("Not yet. Its first look runs in its conversation."),
  ).toBeTruthy();
  expect(await view.findByText("Renewal for Acme is due Friday")).toBeTruthy();
  expect(view.getByText("Raised")).toBeTruthy();
  expect(view.getByText("Held back")).toBeTruthy();
  expect(
    view.getByText("Raised 1, held back 1, in the last 30 days."),
  ).toBeTruthy();
  // The instructions row opens their screen.
  const instructions = await view.findByText("Your version 2");
  expect(instructions.closest("a")?.getAttribute("href")).toBe(
    "/settings/chief-of-staff/instructions",
  );

  await view.findByText("Support");
  fireEvent.click(switchFor(view, "Support"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/coverage`,
    body: { bots: [{ botId: "support", enabled: false }] },
  });
  await waitFor(() =>
    expect(switchFor(view, "Support").getAttribute("aria-checked")).toBe(
      "false",
    ),
  );
});

/*
 * The admin switched proactivity off for everybody after the person set it up. The page said "Your
 * admin turned off Proactivity for you." at the top and still marked its Bots "Proactivity on" below:
 * every notice and line says proactivity in lower case mid-sentence, as a Bot's own page does, and no
 * Bot claims it is on.
 */
test("once set up, while an admin has proactivity off, the page says so once and no Bot says Proactivity on", async () => {
  serving({
    state: { chiefOfStaff: { ...SET_UP, nextSweepAt: null }, off: "admin" },
  });
  const { view } = drawn("/settings/chief-of-staff");
  expect(
    await view.findByText("Your admin turned off proactivity for you."),
  ).toBeTruthy();
  expect(view.getByText("None while proactivity is off.")).toBeTruthy();
  await view.findByText("Sales");
  expect(view.queryByText("Proactivity on")).toBeNull();
  expect(view.container.textContent).not.toMatch(/[a-z,.] Proactivity/);
});

test("on its page, a new schedule is saved as soon as it is picked, and the page shows it", async () => {
  const writes = serving({ state: { chiefOfStaff: SET_UP, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  const often = await view.findByRole("combobox", {
    name: "How often it looks",
  });
  expect(often.textContent).toBe("Every hour");
  const user = userEvent.setup({ document });
  await user.click(often);
  await user.click(await view.findByRole("option", { name: "Twice a day" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/schedule`,
    body: { intervalMinutes: 720 },
  });
  expect(writes[0]?.key).toBeTruthy();
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "How often it looks" }).textContent,
    ).toBe("Twice a day"),
  );
  // Once the save is done the pick is what the server saved, read again too.
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { name: "How often it looks" })
        .hasAttribute("data-disabled"),
    ).toBe(false),
  );
  expect(
    view.getByRole("combobox", { name: "How often it looks" }).textContent,
  ).toBe("Twice a day");
});

test("a server from before schedules: no schedule to pick, and its looks are said as before", async () => {
  serving({ state: { chiefOfStaff: BEFORE_SCHEDULES, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  expect(await view.findByText("Last look")).toBeTruthy();
  expect(view.getByText("Next look")).toBeTruthy();
  expect(
    view.queryByRole("combobox", { name: "How often it looks" }),
  ).toBeNull();
  cleanup();
  queryClient.clear();
  serving({ state: { chiefOfStaff: BEFORE_SCHEDULES, off: null } });
  const row = drawn("/settings/notifications");
  expect(await row.view.findByText("Covers 2 Bots.")).toBeTruthy();
});

test("the Notifications row says how often it looks", async () => {
  serving({
    state: { chiefOfStaff: { ...SET_UP, intervalMinutes: 240 }, off: null },
  });
  const { view } = drawn("/settings/notifications");
  expect(
    await view.findByText("Covers 2 Bots. Looks every 4 hours."),
  ).toBeTruthy();
});

test("Notifications has a row that sets it up, or opens it", async () => {
  serving({ state: { chiefOfStaff: null, off: null } });
  const first = drawn("/settings/notifications");
  const row = await first.view.findByText("Set up a Chief of Staff");
  expect(row.closest("a")?.getAttribute("href")).toBe(
    "/settings/chief-of-staff",
  );
  cleanup();
  queryClient.clear();
  serving({ state: { chiefOfStaff: SET_UP, off: null } });
  const second = drawn("/settings/notifications");
  expect(await second.view.findByText(/Covers 2 Bots/)).toBeTruthy();
});

test("instructions: edit and Save adds a version, a past version goes back in the box, Reset puts back the default", async () => {
  const writes = serving({ state: { chiefOfStaff: SET_UP, off: null } });
  const { view } = drawn("/settings/chief-of-staff/instructions");
  const box = (await view.findByRole("textbox", {
    name: "Instructions",
  })) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toBe(INSTRUCTIONS_V2.text));
  const save = view.getByRole("button", { name: "Save" });
  // Nothing to save until it changes.
  expect(save.hasAttribute("disabled")).toBe(true);

  // History: newest first, the current one marked, the default one behind it.
  expect(await view.findByText("Version 2")).toBeTruthy();
  expect(view.getByText("Current")).toBeTruthy();
  expect(view.getByText("Version 1")).toBeTruthy();
  expect(view.getByText("Default")).toBeTruthy();

  const user = userEvent.setup({ document });
  await user.clear(box);
  await user.type(box, "Raise only what needs me before noon.");
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/instructions`,
    body: { text: "Raise only what needs me before noon." },
  });
  expect(await view.findByText("Saved")).toBeTruthy();

  // A past version goes back in the box, to save again.
  fireEvent.click(view.getByRole("button", { name: "Use version 1" }));
  expect(box.value).toBe(DEFAULT_TEXT);

  fireEvent.click(view.getByRole("button", { name: "Reset to default" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toMatchObject({
    method: "POST",
    path: `${BASE}/instructions/reset`,
  });
  await waitFor(() => expect(box.value).toBe(DEFAULT_TEXT));
  // The default is in force: nothing to reset to.
  await waitFor(() =>
    expect(
      view
        .getByRole("button", { name: "Reset to default" })
        .hasAttribute("disabled"),
    ).toBe(true),
  );
});

/*
 * Everyone allowed proactivity simply has a Chief of Staff: a read makes it, and its first look runs
 * live the first time they open its page. Nobody presses Set up for one they already have.
 */
const setUps = (writes: ReturnType<typeof serving>) =>
  writes.filter((write) => write.path === `${BASE}/set-up`);

test("a Chief of Staff that has never looked runs its first look once, as its page opens", async () => {
  const writes = serving({
    state: { chiefOfStaff: { ...SEES_MORE, hasLooked: false }, off: null },
  });
  const first = drawn("/settings/chief-of-staff");
  // Its page, not setup: there is no Set up to press.
  await first.view.findByRole("button", { name: /Open conversation/ });
  expect(first.view.queryByRole("button", { name: "Set up" })).toBeNull();
  await waitFor(() => expect(setUps(writes)).toHaveLength(1));
  expect(setUps(writes)[0]).toMatchObject({ method: "POST", body: {} });
  expect(setUps(writes)[0]?.key).toBeTruthy();
  // It stays on its page: the person watches from here, or opens the conversation.
  expect(first.router.state.location.pathname).toBe("/settings/chief-of-staff");

  // Read again behind the page, and opened again while that look runs: no second look.
  await queryClient.invalidateQueries();
  cleanup();
  const again = drawn("/settings/chief-of-staff");
  await again.view.findByRole("button", { name: /Open conversation/ });
  await settleReactWork();
  expect(setUps(writes)).toHaveLength(1);
});

test("no first look while it is paused, proactivity is off, or it has looked already", async () => {
  for (const [chiefOfStaff, off] of [
    [{ ...SEES_MORE, hasLooked: false, paused: true }, null],
    [{ ...SEES_MORE, hasLooked: false }, "person"],
    [{ ...SEES_MORE, hasLooked: true }, null],
  ] as const) {
    const writes = serving({ state: { chiefOfStaff, off } });
    const { view } = drawn("/settings/chief-of-staff");
    await view.findByRole("button", { name: /Open conversation/ });
    await settleReactWork();
    expect(setUps(writes)).toHaveLength(0);
    cleanup();
    queryClient.clear();
  }
});

test("each app's switch sends that app alone, and a cut-off connection says where to reconnect", async () => {
  const writes = serving({ state: { chiefOfStaff: SEES_MORE, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  const gmail = await view.findByRole("switch", { name: "Read Gmail" });
  expect(gmail.getAttribute("aria-checked")).toBe("true");
  // Slack's connection was cut off: the row says so and links to Apps.
  const slack = view.container.querySelector('[data-app-id="slack"]');
  const reconnect = slack?.querySelector("a");
  expect(reconnect?.getAttribute("href")).toBe("/connections");

  fireEvent.click(gmail);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: `${BASE}/apps`,
    body: { apps: [{ appId: "gmail", enabled: false }] },
  });
  expect(writes[0]?.key).toBeTruthy();
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Read Gmail" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
});

test("Pause sends paused, and the page says it won't look until it is started again", async () => {
  const writes = serving({ state: { chiefOfStaff: SEES_MORE, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  const pause = await view.findByRole("switch", {
    name: "Pause your Chief of Staff",
  });
  expect(pause.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(pause);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: BASE,
    body: { paused: true },
  });
  expect(await view.findByText("None while it's paused.")).toBeTruthy();
  fireEvent.click(
    view.getByRole("switch", { name: "Pause your Chief of Staff" }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]?.body).toEqual({ paused: false });
});

test("any of the person's own Bots can be the Chief of Staff, and OpenBot's own again", async () => {
  const writes = serving({ state: { chiefOfStaff: SEES_MORE, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  const chooser = await view.findByRole("combobox", {
    name: "Which Bot is your Chief of Staff",
  });
  expect(chooser.textContent).toBe("OpenBot's own");
  const user = userEvent.setup({ document });
  await user.click(chooser);
  // Their own Bots only: Support is shared with them, and OpenBot's own is offered once.
  expect(await view.findByRole("option", { name: "Sales" })).toBeTruthy();
  expect(view.queryByRole("option", { name: "Support" })).toBeNull();
  expect(view.queryByRole("option", { name: "Chief of Staff" })).toBeNull();
  await user.click(view.getByRole("option", { name: "Sales" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    method: "PUT",
    path: `${BASE}/bot`,
    body: { botId: "sales" },
  });
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" })
        .textContent,
    ).toBe("Sales"),
  );

  await user.click(
    view.getByRole("combobox", { name: "Which Bot is your Chief of Staff" }),
  );
  await user.click(await view.findByRole("option", { name: "OpenBot's own" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]?.body).toEqual({ botId: null });
});

test("a server from before the Chief of Staff read apps shows no apps, Pause or Bot chooser, and asks for none", async () => {
  const writes = serving({ state: { chiefOfStaff: SET_UP, off: null } });
  const { view } = drawn("/settings/chief-of-staff");
  await view.findByText("Bots it covers");
  await settleReactWork();
  expect(view.queryByText("Apps it reads")).toBeNull();
  expect(
    view.queryByRole("switch", { name: "Pause your Chief of Staff" }),
  ).toBeNull();
  expect(
    view.queryByRole("combobox", { name: "Which Bot is your Chief of Staff" }),
  ).toBeNull();
  expect(writes.reads).not.toContain(`${BASE}/apps`);
  expect(setUps(writes)).toHaveLength(0);
});
