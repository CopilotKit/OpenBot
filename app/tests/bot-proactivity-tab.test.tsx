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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AddEventScreen } from "@/components/bot-proactivity/add-event-screen";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotTabs } from "@/components/bot-profile/bot-tabs";
import { LearnedNote } from "@/components/suggestions/proactivity-page";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ProactivityLook } from "@/lib/bot-proactivity/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { PREFERENCES_PATH } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import {
  CHECK_IN_ITEMS_PATH,
  CHECK_INS_PATH,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's Proactivity tab, through the real components and a fake of OpenBot's API at the fetch
 * boundary that keeps the server's rules: a check made with no conversation goes to the person's own
 * one with the Bot (so the switch sends only the Bot), the switch turns every check of the Bot on or
 * off, Turn back on clears the pause, the note is stored trimmed, and an event test answers which of
 * the recent real events would have woken it.
 *
 * Proactivity 2, slice S2: "Bots, the Bot, Proactivity tab, switch".
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  queryClient.clear();
});

const BOT = "inbox";
const AGENT = { id: BOT, name: "Inbox Bot", endpoint: null } as AgentProfile;
const NOTE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-note`;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-pause`;
const CHIEF_OF_STAFF_PATH = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;
const SOURCES_PATH = `${ORGANIZATION_PATH}/event-wake-up-sources`;
const ACTIVITY_PATH = `${ORGANIZATION_PATH}/people/me/proactivity/activity`;
const now = new Date().toISOString();

type Check = {
  id: string;
  botId: string;
  conversationId: string;
  subject: string;
  focus: string;
  enabled: boolean;
  intervalMinutes: number;
  /** How its last look ended, as the server answers it; none before its first. */
  lastRun?: Record<string, unknown> | null;
};

const shaped = (check: Check) => ({
  sourceLink: null,
  nextRunAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  followsChiefOfStaff: false,
  createdAt: now,
  updatedAt: now,
  ...check,
});

/** What the fake server holds. */
let checks: Check[] = [];
let note = "";
let paused = false;
/** Whether an admin lets this person's Bots be proactive, as the check-ins list answers. */
let allowed = true;
let eventWakeUps = true;
/** The person's Chief of Staff, or null for none. */
let chief: Record<string, unknown> | null = null;
/** What the Chief of Staff closed of what the person's Bots raised, newest first. */
let closed: {
  item: Record<string, unknown> & { botId: string };
  outcome: "raised" | "held";
  raisedAsItemId: string | null;
  why: string | null;
  closedAt: string;
}[] = [];
const sent: { method: string; path: string; body: unknown }[] = [];
/** The person's looks, newest first, as the activity log answers them. */
let looks: ProactivityLook[] = [];

/** The person's latest Gmail messages, as the server reads them for a Test. */
const recentEmails = [
  { summary: "From Dana Lee: My order arrived broken", complaint: true },
  { summary: "From Weekly Digest: This week in design", complaint: false },
  { summary: "From Sam Ortiz: Still no refund", complaint: true },
];

function serving() {
  sent.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const listed = answerBotsList(input, init, {
      visible: [{ id: BOT, name: "Inbox Bot", mine: true }],
    });
    if (listed) return listed;
    if (method !== "GET") sent.push({ method, path, body });

    if (path === CHECK_INS_PATH && method === "POST") {
      // The server's rule: no conversation named is the person's own one with the Bot.
      const made: Check = {
        id: `check-${checks.length + 1}`,
        botId: body.botId,
        conversationId: body.conversationId ?? `own-${body.botId}`,
        subject: body.subject ?? "",
        focus: body.focus ?? "",
        enabled: true,
        intervalMinutes: body.intervalMinutes ?? 1440,
      };
      checks.push(made);
      return Response.json({ checkIn: shaped(made) }, { status: 201 });
    }
    const one = path.match(/\/check-ins\/([^/]+)$/);
    if (one && method === "PATCH") {
      const check = checks.find((each) => each.id === one[1]);
      if (!check) return Response.json({}, { status: 404 });
      Object.assign(check, body);
      return Response.json({ checkIn: shaped(check) });
    }
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: checks.map(shaped),
        allowed,
        nextCursor: null,
      });
    if (path === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (path === PREFERENCES_PATH)
      return Response.json({ proactive: "on", skin: "openbot" });
    if (path === CHIEF_OF_STAFF_PATH)
      return Response.json({ chiefOfStaff: chief, off: null });
    if (path === `${CHIEF_OF_STAFF_PATH}/coverage`)
      return Response.json({ coverage: [], nextCursor: null });
    if (path === `${CHIEF_OF_STAFF_PATH}/closed-items`) {
      // The server's rule: with botId, only that Bot's, every outcome.
      const botId = new URL(String(input), "http://x").searchParams.get(
        "botId",
      );
      return Response.json({
        items: closed.filter((one) => !botId || one.item.botId === botId),
        nextCursor: null,
      });
    }
    const raise = path.match(
      /\/people\/me\/proactivity\/held-back\/([^/]+)\/raise$/,
    );
    if (raise && method === "POST") {
      // The server's rule: a held item comes to the person as an item of its own, once.
      const held = closed.find((one) => one.item.id === raise[1]);
      if (held?.outcome !== "held") return Response.json({}, { status: 404 });
      const alreadyRaised = held.raisedAsItemId !== null;
      held.raisedAsItemId ??= `raised-${raise[1]}`;
      return Response.json({
        itemId: held.raisedAsItemId,
        heldBackItemId: raise[1],
        alreadyRaised,
      });
    }
    if (path === ACTIVITY_PATH) {
      // The server's rule: with botId, the Bot's own looks and each checks look that weighed its items.
      const botId = new URL(String(input), "http://x").searchParams.get(
        "botId",
      );
      return Response.json({
        looks: looks.filter(
          (one) =>
            !botId ||
            one.bot.id === botId ||
            one.heldBack.some((item) => item.fromBot.id === botId),
        ),
        nextCursor: null,
      });
    }
    if (path === NOTE_PATH) {
      if (method === "PATCH") note = String(body.content).trim();
      return Response.json({
        checkInNote: {
          botId: BOT,
          content: note,
          updatedAt: note ? now : null,
          writtenAt: null,
        },
      });
    }
    if (path === PAUSE_PATH) {
      if (method === "DELETE") {
        paused = false;
        return new Response(null, { status: 204 });
      }
      return Response.json({
        pause: paused
          ? {
              botId: BOT,
              pausedAt: now,
              why: "Nothing this Bot raised got an answer in 14 days, so it stopped looking.",
            }
          : null,
      });
    }
    if (path === SOURCES_PATH)
      return Response.json({
        sources: [
          {
            source: "app",
            app: "gmail",
            name: "Gmail",
            available: true,
            unavailableReason: null,
            delivery: "realtime",
            events: [
              {
                eventType: "GMAIL_NEW_GMAIL_MESSAGE",
                // Composio's own name for it, as a server passed it on: the picker says it plainly.
                eventName: "New Gmail Message Received Trigger",
                description: "",
              },
            ],
          },
          {
            source: "webhook",
            app: null,
            name: "Webhook",
            available: true,
            unavailableReason: null,
            delivery: "webhook",
            events: [],
          },
        ],
        limits: { eventsPerHour: 30, eventsPerDay: 720 },
      });
    if (path.endsWith("/event-wake-up-test") && method === "POST") {
      // A webhook has no past events to read: the server says so, and how to send one.
      if (body.source === "webhook")
        return Response.json({
          events: [],
          note: "A webhook has no past events OpenBot can read. Save it, send one event to the address it gives you, and Test again.",
          readFrom: null,
        });
      // None has reached OpenBot yet, so the server reads the person's latest mail from Gmail and
      // runs its check on each against the person's words.
      const wantsComplaints = /complaint/i.test(body.condition ?? "");
      return Response.json({
        events: recentEmails.map((email) => ({
          summary: email.summary,
          receivedAt: now,
          wouldWake: !body.condition || (wantsComplaints && email.complaint),
          reason: body.condition
            ? email.complaint
              ? "A customer is unhappy."
              : "A newsletter, not a complaint."
            : null,
          origin: "read",
        })),
        note: null,
        readFrom: "composio-gmail",
      });
    }
    if (path.endsWith("/event-wake-ups"))
      return Response.json({ eventWakeUps: [], nextCursor: null });
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  // The app's one client is shared by every file in the run: start from nothing another left.
  queryClient.clear();
  checks = [];
  note = "";
  paused = false;
  allowed = true;
  eventWakeUps = true;
  chief = null;
  closed = [];
  looks = [];
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps,
  });
});

/** The tab and the screens it opens, at the addresses the app gives them. */
async function draw(node: ReactNode, at = `/bots/${BOT}/proactivity`) {
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      page("/bots/$agentId/proactivity", () => node),
      page("/bots/$agentId/proactivity/learned", () => (
        <LearnedNote agentId={BOT} titled={false} />
      )),
      page("/bots/$agentId/proactivity/events/new", () => (
        <AddEventScreen agent={AGENT} />
      )),
      page("/bots/$agentId", () => null),
      page("/bots/$agentId/settings", () => null),
      page("/chief-of-staff/tasks", () => null),
    ]),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

test("a Bot with no proactive check is made proactive from its tab with one switch", async () => {
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);
  const proactive = await view.findByRole("switch", { name: "Proactive" });
  expect(proactive.getAttribute("aria-checked")).toBe("false");

  const user = userEvent.setup({ document });
  await user.click(proactive);
  // Only the Bot: the server makes it in the person's own conversation with the Bot.
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      path: CHECK_INS_PATH,
      body: { botId: BOT },
    }),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Proactive" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  // On, the tab shows how it watches: Add focus, and Add event where events can wake it.
  const hrefOf = async (text: string) =>
    (await view.findByText(text)).closest("a")?.getAttribute("href");
  expect(await hrefOf("Add focus")).toBe(
    `/bots/${BOT}/proactivity/focuses/new`,
  );
  expect(await hrefOf("Add event")).toBe(`/bots/${BOT}/proactivity/events/new`);

  // Off turns every check of the Bot off, and keeps them.
  await user.click(view.getByRole("switch", { name: "Proactive" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "PATCH",
      path: `${CHECK_INS_PATH}/check-1`,
      body: { enabled: false },
    }),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Proactive" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(checks).toHaveLength(1);
});

/*
 * FOUND IN CI ON THE PROACTIVITY 2 MERGE (10 Dec 2026, backend run-guard journey): main's fix that a
 * check-in OpenBot stopped reads stopped, with why, on the Bot's Proactivity (OpenBot #3346) lived on
 * the old panel; the new tab's focus row said only "Its last look failed". A stop and a failure each
 * say what happened and why on the row, with `data-last-check` saying which.
 */
test("a focus whose last look OpenBot stopped says stopped, with why, on its row", async () => {
  const why =
    "It kept reading the same Confluence pages without getting further, so OpenBot stopped it.";
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: `own-${BOT}`,
      subject: "Confluence",
      focus: "pages that changed",
      enabled: true,
      intervalMinutes: 1440,
      lastRun: {
        outcome: "failed",
        stopReason: "repeating",
        why,
        itemsRaised: 0,
        startedAt: now,
        finishedAt: now,
      },
    },
  ];
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);
  const row = (await view.findByText(/Looks for: pages that changed/)).closest(
    "a",
  ) as HTMLElement;
  const line = await waitFor(() => {
    const found = row.querySelector("[data-last-check]");
    if (!found) throw new Error("no last-check line yet");
    return found;
  });
  expect(line.getAttribute("data-last-check")).toBe("stopped");
  expect(line.textContent).toMatch(/^Stopped /);
  expect(line.textContent).toContain(why);
  expect(row.textContent).not.toContain("Nothing needed you");
});

test("a paused Bot's tab says so, and Turn back on turns it back on", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  paused = true;
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);
  const notice = await view.findByText("Proactivity is paused");
  const alert = notice.closest("[role=alert]");
  const scope = alert instanceof HTMLElement ? within(alert) : view;
  const user = userEvent.setup({ document });
  await user.click(scope.getByRole("button", { name: "Turn back on" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "DELETE",
      path: PAUSE_PATH,
      body: undefined,
    }),
  );
  await waitFor(() =>
    expect(view.queryByText("Proactivity is paused")).toBeNull(),
  );
});

test("while an admin has proactivity off, the tab says so first, never that it paused, and its switch can't be pressed", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  paused = true;
  allowed = false;
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);
  expect(
    await view.findByText("Your admin turned off proactivity for you."),
  ).toBeTruthy();
  const proactive = await view.findByRole("switch", { name: "Proactive" });
  expect(proactive.getAttribute("aria-disabled")).toBe("true");
  // Asked for its learned note too, so the pause has had every chance to be drawn.
  await view.findByText(/Nothing learned yet|thing learned/);
  expect(view.queryByText("Proactivity is paused")).toBeNull();
  expect(view.queryByRole("button", { name: "Turn back on" })).toBeNull();
});

/*
 * Found on the end-to-end box: a Bot's What it raised listed only what the Chief of Staff held back.
 * The item it raised at 10:11, which the Chief of Staff took up and raised to the person as a Now
 * item, was missing: the list kept only held-back outcomes. Everything the Bot raised shows, each
 * with its fate.
 */
test("What it raised lists everything the Bot raised with its fate: raised to you opens Tasks, held back says why", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  chief = {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: now,
    lastRun: null,
    nextSweepAt: now,
    intervalMinutes: 240,
    covered: 1,
  };
  const reported = (id: string, title: string) => ({
    id,
    botId: BOT,
    checkInId: "check-1",
    status: "superseded",
    deliveredAt: now,
    resolvedAt: now,
    title,
    detail: `${title}.`,
    sourceApp: "Gmail",
    sourceRef: null,
    sourceLink: null,
    pingId: null,
    createdAt: now,
    feedback: null,
  });
  closed = [
    {
      item: reported("ab952ba0", "Two pull requests wait on your review"),
      outcome: "raised",
      raisedAsItemId: "d14a6b53",
      why: null,
      closedAt: now,
    },
    {
      item: reported("held-1", "A newsletter changed its sending day"),
      outcome: "held",
      raisedAsItemId: null,
      why: "Only for information, and nothing to do.",
      closedAt: now,
    },
    {
      // Another Bot's: never on this Bot's tab.
      item: { ...reported("other-1", "Renew the domain"), botId: "sales" },
      outcome: "raised",
      raisedAsItemId: "d14a6b54",
      why: null,
      closedAt: now,
    },
  ];
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);

  // Red before: only held-back outcomes were listed, so the item the Chief of Staff took up was missing.
  const raised = await view.findByRole("link", {
    name: /Two pull requests wait on your review/,
  });
  expect(raised.getAttribute("href")).toBe("/chief-of-staff/tasks");
  expect(raised.getAttribute("data-row")).toBe("raised-to-you");

  const held = (
    await view.findByText("A newsletter changed its sending day")
  ).closest("[data-row]");
  expect(held?.getAttribute("data-row")).toBe("held-back");
  expect(
    within(held as HTMLElement).getByText(
      "Only for information, and nothing to do.",
      { exact: false },
    ),
  ).toBeTruthy();
  expect(view.queryByText("Renew the domain")).toBeNull();
});

/*
 * Found on staging, 1 Jan 2027: a Bot whose finding its checks across Bots held back showed the held
 * row with no Raise anyway, and Recent looks said it hadn't looked yet, though a look had weighed it.
 * The held row names the finding, says why under it, and offers Raise anyway; the look that held it
 * is one of the Bot's Recent looks.
 */
test("a held finding is listed by its own title, with why and Raise anyway, and the look that held it is in Recent looks", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "Launch campaign",
      focus: "Links in the launch email",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  chief = {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: now,
    lastRun: null,
    nextSweepAt: now,
    intervalMinutes: 240,
    covered: 1,
  };
  closed = [
    {
      item: {
        id: "held-1",
        botId: BOT,
        checkInId: "check-1",
        status: "superseded",
        deliveredAt: now,
        resolvedAt: now,
        title: "Fix the launch email link",
        detail: "The link in the launch email is broken.",
        sourceApp: "Gmail",
        sourceRef: null,
        sourceLink: null,
        pingId: null,
        createdAt: now,
        feedback: null,
      },
      outcome: "held",
      raisedAsItemId: null,
      why: "A test link, not the real email.",
      closedAt: now,
    },
  ];
  looks = [
    {
      id: "run-checks",
      kind: "look",
      bot: { id: "cos", name: "Chief of Staff", avatarSeed: "cos" },
      chiefOfStaff: true,
      checkInId: "chk_cos",
      startedAt: now,
      finishedAt: now,
      wake: {
        source: "bot_report",
        event: null,
        fromBots: [{ id: BOT, name: "Inbox Bot", avatarSeed: BOT }],
        inFlight: null,
      },
      round: null,
      reads: { total: 0, apps: [] },
      outcome: {
        state: "held_back",
        raised: 0,
        heldBack: 1,
        skipReason: null,
        why: "Held back: A test link, not the real email.",
      },
      looks: 1,
      heldBack: [
        {
          itemId: "held-1",
          title: "Fix the launch email link",
          fromBot: { id: BOT, name: "Inbox Bot", avatarSeed: BOT },
          raisedAnyway: false,
          why: "A test link, not the real email.",
        },
      ],
    } as ProactivityLook,
  ];
  serving();
  const { view } = await draw(<ProactivityTab agent={AGENT} />);

  const held = (await view.findByText("Fix the launch email link")).closest(
    "[data-row]",
  ) as HTMLElement;
  expect(held.getAttribute("data-row")).toBe("held-back");
  expect(held.querySelector("[data-held-why]")?.textContent).toBe(
    "A test link, not the real email.",
  );

  // The look that held it is one of its looks: never "hasn't looked yet".
  await waitFor(() =>
    expect(
      view.container.querySelectorAll('[data-row="recent-look"]'),
    ).toHaveLength(1),
  );

  // Raise anyway brings it to the person, once, and the row says it was raised.
  await userEvent.click(
    within(held).getByRole("button", { name: "Raise anyway" }),
  );
  await waitFor(() =>
    expect(
      sent.filter((one) => one.path.endsWith("/held-back/held-1/raise")),
    ).toHaveLength(1),
  );
  await waitFor(() =>
    expect(
      within(
        (view
          .getByText("Fix the launch email link")
          .closest("[data-row]") as HTMLElement) ?? held,
      ).queryByRole("button", { name: "Raise anyway" }),
    ).toBeNull(),
  );
});

test("What it has learned opens on its own screen, where the person rewrites it", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  note = '- Not worth raising: "Lunch menu changed"';
  serving();
  const { view, router } = await draw(<ProactivityTab agent={AGENT} />);
  const user = userEvent.setup({ document, delay: null });
  const learned = await view.findByRole("link", {
    name: /1 thing learned/,
  });
  await user.click(learned);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      `/bots/${BOT}/proactivity/learned`,
    ),
  );
  const box = (await view.findByLabelText(
    "What it has learned",
  )) as HTMLTextAreaElement;
  await waitFor(() => expect(box.value).toContain("Lunch menu changed"));
  await user.clear(box);
  await user.type(box, "  Only raise invoices over $1,000.  ");
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "PATCH",
      path: NOTE_PATH,
      body: { content: "  Only raise invoices over $1,000.  " },
    }),
  );
  await waitFor(() =>
    expect(box.value).toBe("Only raise invoices over $1,000."),
  );
});

test("Add event's test says which of the last few real events would have woken it", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "My inbox",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  serving();
  const { view } = await draw(null, `/bots/${BOT}/proactivity/events/new`);
  const user = userEvent.setup({ document, delay: null });
  await user.click(await view.findByRole("combobox", { name: "Event source" }));
  await user.click(await view.findByRole("option", { name: "Gmail" }));
  await user.click(await view.findByRole("combobox", { name: "Event" }));
  await user.click(
    await view.findByRole("option", { name: "A new email arrives in Gmail" }),
  );
  await user.type(view.getByLabelText(/Only if/), "It's a customer complaint");
  await user.click(view.getByRole("button", { name: "Test" }));

  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      path: `${CHECK_INS_PATH}/check-1/event-wake-up-test`,
      body: {
        source: "app",
        app: "gmail",
        eventType: "GMAIL_NEW_GMAIL_MESSAGE",
        condition: "It's a customer complaint",
      },
    }),
  );
  const results = await view.findByRole("region", { name: "Test results" });
  const rows = within(results).getAllByText(/^From /);
  expect(rows).toHaveLength(3);
  const woke = results.querySelectorAll("[data-would-wake=true]");
  expect([...woke].map((row) => row.textContent)).toEqual([
    expect.stringContaining("My order arrived broken"),
    expect.stringContaining("Still no refund"),
  ]);
  // Before any event has arrived, the results are the person's own latest mail, and say so.
  // The app it read from by the one rule, even when the server names it by its key.
  expect(results.getAttribute("data-read-from")).toBe("Gmail");
  expect(results.textContent).toContain("in Gmail");
  expect(results.textContent).not.toMatch(/composio/i);
  expect(
    [...results.querySelectorAll("[data-row=test-event]")].map((row) =>
      row.getAttribute("data-origin"),
    ),
  ).toEqual(["read", "read", "read"]);
  // A test saves nothing.
  expect(sent.filter((each) => each.path.endsWith("/event-wake-ups"))).toEqual(
    [],
  );
});

test("Add event's test on a webhook, which has no past events, says how to send one", async () => {
  checks = [
    {
      id: "check-1",
      botId: BOT,
      conversationId: "own-inbox",
      subject: "My inbox",
      focus: "",
      enabled: true,
      intervalMinutes: 60,
    },
  ];
  serving();
  const { view } = await draw(null, `/bots/${BOT}/proactivity/events/new`);
  const user = userEvent.setup({ document, delay: null });
  await user.click(await view.findByRole("combobox", { name: "Event source" }));
  await user.click(await view.findByRole("option", { name: "Webhook" }));
  await user.click(view.getByRole("button", { name: "Test" }));
  const said = await view.findByRole("status");
  expect(said.getAttribute("data-row")).toBe("test-none");
  expect(said.textContent).toMatch(/send one event/);
  expect(view.queryByRole("region", { name: "Test results" })).toBeNull();
});

test("the Bot page's tabs are links, and the old Proactivity address opens the tab", async () => {
  // The app's own route tree, as it ships: the address a Proactivity row used to open still opens.
  const shipped = createRouter({ routeTree, context: {} as never });
  const paths = Object.keys(shipped.routesByPath);
  for (const path of [
    "/bots/$agentId",
    "/bots/$agentId/proactivity",
    "/bots/$agentId/settings",
    "/routines/check-ins/$checkInId",
  ])
    expect(paths).toContain(path);

  serving();
  const { view } = await draw(<BotTabs agentId={BOT} tab="proactivity" />);
  const nav = await view.findByRole("navigation", { name: "Bot pages" });
  const tabs = within(nav).getAllByRole("tab");
  expect(tabs.map((tab) => tab.getAttribute("href"))).toEqual([
    `/bots/${BOT}`,
    `/bots/${BOT}/proactivity`,
    `/bots/${BOT}/settings`,
  ]);
  const current = within(nav).getByRole("tab", { name: "Proactivity" });
  expect(current.getAttribute("aria-current")).toBe("page");
  expect(current.getAttribute("aria-selected")).toBe("true");
});
