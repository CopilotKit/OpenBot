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
import { SkillsSections } from "@/components/bot-profile/access";
import { AccessRequestWatch } from "@/components/plugins/access-request-watch";
import { UpdateRoutingSection } from "@/components/settings/update-routing";
import type { AgentProfile } from "@/lib/agents/queries";
import { applyHint } from "@/lib/live/apply-hints";
import { queryClient } from "@/query-client";
import { meResponse } from "./accounts-api";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
  botGrantsPath,
  botGrantsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  NOTIFICATION_SETTINGS_PATH,
  TRANSPORTS_PATH,
} from "./notifications-api";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

/**
 * SWITCHES PRESSED ONE AFTER ANOTHER READ EACH LIST TWICE: AFTER THE FIRST AND AFTER THE LAST.
 *
 * Switching several skills in a row read the same lists again for every press. Each press read
 * every list it changes again when its answer came (the Bot's grants, the organization's skills,
 * the requests for apps), and read them again for the server's `dataChanged` hint about the same
 * press, and once more after that when the first read was still under way.
 *
 * Holding a hint back for this tab's own writes has a limit: ten seconds, then it is read whatever
 * is still out, and a write on one screen never holds up another screen's reads.
 *
 * The real screen (a Bot's Skills page, with the admins' request watch mounted around it, as every
 * page has), the app's own query client and the real hint handler. Only the server is faked: it
 * keeps one set of grants behind every read, and sends its hint for a write as the write lands,
 * before its answer, which is the earliest the real one can.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

let clock: ReturnType<typeof queryClock> | undefined;
const originalFetch = global.fetch;
afterEach(async () => {
  // Whatever a test left waiting is read now, so nothing it pressed carries into the next.
  await clock?.pass(LONG_AFTER);
  cleanup();
  clock?.stop();
  clock = undefined;
  global.fetch = originalFetch;
  queryClient.clear();
});

/** Longer than any wait the app puts between a press and reading its lists again. */
const LONG_AFTER = 15_000;

/** A second between one press's answer and the next press: a person going down a list. */
const PACE = 1_000;

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/** Every way the server can send an update. */
const TRANSPORTS = ["push", "slack", "teams", "sms"];

/** The skills this admin may put on their own Bot, each with a switch, by title. */
const SKILLS = [
  { slug: "weekly-report", title: "Weekly report" },
  { slug: "tide-report", title: "Tide report" },
  { slug: "quote-writer", title: "Quote writer" },
  { slug: "receipts", title: "Receipts" },
];

/**
 * The server: one set of what the Bot holds behind the Bot's grants and the skills list, writes
 * taken or refused one at a time, and each full read of the three lists counted.
 */
function servingAsTheServer() {
  const server = {
    held: new Set<string>(["weekly-report"]),
    /** Skills whose switch the server refuses. */
    refuse: new Set<string>(),
    reads: { grants: 0, skills: 0, requests: 0 },
    /** A change somebody else makes, on the server, before this write commits. */
    meanwhile: undefined as (() => void) | undefined,
    /** Each write as it arrives, held until the test lets the server answer it. */
    writes: [] as (() => void)[],
    /** The ways this admin hears of a Bot's progress. */
    progress: ["push"],
  };
  const hint = () =>
    applyHint(queryClient, { changed: ["grants"], botId: BOT.id });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.invalid");
    const method = (init?.method ?? "GET").toUpperCase();
    const grants = botGrantsPath(BOT.id);
    if (url.pathname.startsWith(`${grants}/`) && method !== "GET") {
      const grantId = decodeURIComponent(url.pathname.slice(grants.length + 1));
      const slug = grantId.slice("skill:".length);
      await new Promise<void>((answer) => server.writes.push(answer));
      if (server.refuse.has(slug))
        return Response.json(
          {
            type: "about:blank",
            title: "Forbidden",
            status: 403,
            detail: "You can't change that Bot.",
          },
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        );
      if (method === "PUT") server.held.add(slug);
      else server.held.delete(slug);
      server.meanwhile?.();
      server.meanwhile = undefined;
      // Committed: the server's hint goes out before its answer.
      hint();
      return method === "PUT"
        ? Response.json({
            id: grantId,
            kind: "skill",
            ref: slug,
            action: null,
            skill: null,
          })
        : new Response(null, { status: 204 });
    }
    if (method === "GET" && url.pathname === grants) {
      if (!url.searchParams.has("cursor")) server.reads.grants += 1;
      return botGrantsResponse({
        skills: SKILLS.filter(({ slug }) => server.held.has(slug)).map(
          ({ slug, title }) => ({ slug, title, summary: `${title}.` }),
        ),
      });
    }
    if (method === "GET" && url.pathname === SKILLS_PATH) {
      if (!url.searchParams.has("cursor")) server.reads.skills += 1;
      return skillsResponse(
        SKILLS.map(({ slug, title }) => ({
          slug,
          title,
          summary: `${title}.`,
          ownerUserId: "me",
          grantedTo: server.held.has(slug) ? [BOT.id] : [],
          usableOnYourBots: true,
        })),
      );
    }
    if (method === "GET" && url.pathname === APP_ACCESS_REQUESTS_PATH) {
      if (!url.searchParams.has("cursor")) server.reads.requests += 1;
      return appAccessRequestsResponse([]);
    }
    // Where this admin's updates go, on Settings, Notifications: a screen with writes of its own.
    if (url.pathname === TRANSPORTS_PATH)
      return Response.json({
        notificationTransports: TRANSPORTS.map((id) => ({ id, title: id })),
        nextCursor: null,
      });
    if (url.pathname === NOTIFICATION_SETTINGS_PATH) {
      if (method === "PATCH") {
        // The way switched (`routingChanges`), or, to a server that takes no such change, the route.
        const body = JSON.parse(String(init?.body)) as {
          routingChanges?: {
            progress?: { add?: string[]; remove?: string[] };
          };
          routing?: { progress?: string[] | "all" };
        };
        const change = body.routingChanges?.progress;
        const route = body.routing?.progress;
        if (route) server.progress = route === "all" ? [...TRANSPORTS] : route;
        else
          server.progress = server.progress
            .filter((way) => !change?.remove?.includes(way))
            .concat(
              (change?.add ?? []).filter(
                (way) => !server.progress.includes(way),
              ),
            );
      }
      return Response.json({
        routing: {
          progress: server.progress,
          decision: "all",
          question: "all",
          attention: "all",
          appAccessRequest: "all",
        },
        appAccessRequestChannels: [],
      });
    }
    if (url.pathname === APPS_SETTING_PATH) return appsSettingResponse(true);
    if (url.pathname.includes("/handoff"))
      return Response.json({
        handoff: {
          enabled: true,
          canGrant: false,
          reachable: [],
          grantable: true,
        },
      });
    const bots = answerBotsList(input, init, { visible: [] });
    if (bots) return bots;
    return meResponse({
      user: { id: "me", role: "admin", email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
  return { server, hint };
}

/**
 * A Bot's Skills page, as an admin sees it, inside the app's frame; with `notifications`, where
 * their updates go (Settings, Notifications) open beside it, as another tab of the app would be.
 */
async function openSkillsPage({ notifications = false } = {}) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <AccessRequestWatch />
          <SkillsSections agent={BOT} />
          {notifications ? <UpdateRoutingSection /> : null}
        </>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await clock?.pass(10);
  await view.findByRole("switch", { name: "Receipts" });
  await everythingIn();
  return view;
}

/** Every write answered and every read landed. */
async function everythingIn() {
  await waitFor(() => {
    expect(queryClient.isMutating()).toBe(0);
    expect(queryClient.isFetching()).toBe(0);
  });
}

const checked = (view: ReturnType<typeof render>, name: string) =>
  view.getByRole("switch", { name }).getAttribute("aria-checked");

/**
 * Press one skill's switch, see it in its new place while the server has not answered, then let the
 * server answer and wait for the write to settle.
 */
async function press(
  view: ReturnType<typeof render>,
  server: { writes: (() => void)[] },
  name: string,
) {
  const flipped = checked(view, name) === "true" ? "false" : "true";
  const sent = server.writes.length;
  fireEvent.click(view.getByRole("switch", { name }));
  await waitFor(() => expect(server.writes.length).toBe(sent + 1));
  await waitFor(() => expect(checked(view, name)).toBe(flipped));
  server.writes[sent]?.();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
}

test("five switches pressed one after another read each list twice: after the first and after the last", async () => {
  clock = queryClock();
  const { server } = servingAsTheServer();
  const view = await openSkillsPage();
  server.reads = { grants: 0, skills: 0, requests: 0 };

  // The first press reads what it changed the moment it is saved, as one press alone does.
  await press(view, server, "Tide report");
  await everythingIn();
  expect(server.reads).toEqual({ grants: 1, skills: 1, requests: 1 });

  // The next four a second apart each, a person's pace down a list, as measured in a real browser.
  for (const name of [
    "Quote writer",
    "Receipts",
    "Weekly report",
    "Tide report",
  ]) {
    await clock.pass(PACE);
    await press(view, server, name);
  }

  await clock.pass(LONG_AFTER);
  await everythingIn();

  // The Bot's grants, the organization's skills and the requests for apps: each read after the first
  // press and after the last, and no more.
  expect(server.reads).toEqual({ grants: 2, skills: 2, requests: 2 });
  // And what the screen says is what the server holds.
  expect(checked(view, "Weekly report")).toBe("false");
  expect(checked(view, "Tide report")).toBe("false");
  expect(checked(view, "Quote writer")).toBe("true");
  expect(checked(view, "Receipts")).toBe("true");
});

test("somebody else's change still shows: at once with nothing of this tab's out, and after a press when one is", async () => {
  clock = queryClock();
  const { server, hint } = servingAsTheServer();
  const view = await openSkillsPage();

  // Another admin gives the Bot Receipts, in another browser: its hint is read at once.
  server.held.add("receipts");
  hint();
  await waitFor(() => expect(checked(view, "Receipts")).toBe("true"));
  await everythingIn();

  // This admin switches Tide report on while another gives it Quote writer: after the press, both.
  server.meanwhile = () => server.held.add("quote-writer");
  await press(view, server, "Tide report");
  await clock.pass(LONG_AFTER);
  await everythingIn();
  expect(checked(view, "Quote writer")).toBe("true");
  expect(checked(view, "Tide report")).toBe("true");
  expect(checked(view, "Receipts")).toBe("true");
});

test("a save that never answers hides somebody else's change for ten seconds at most", async () => {
  clock = queryClock();
  const { server, hint } = servingAsTheServer();
  const view = await openSkillsPage();

  // This admin switches Tide report on, and the server doesn't answer.
  fireEvent.click(view.getByRole("switch", { name: "Tide report" }));
  await waitFor(() => expect(server.writes.length).toBe(1));

  // Another admin gives the Bot Receipts meanwhile, and the server says so.
  server.held.add("receipts");
  hint();
  await clock.pass(11_000);
  await waitFor(() => expect(checked(view, "Receipts")).toBe("true"));
  // The save still out keeps its place.
  expect(checked(view, "Tide report")).toBe("true");

  server.writes[0]?.();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
});

test("a save still out on one screen holds up no other screen's reads", async () => {
  clock = queryClock();
  const { server } = servingAsTheServer();
  const view = await openSkillsPage({ notifications: true });
  const sms = await view.findByRole("switch", { name: "Progress by SMS" });

  // A skill switched on, and the server doesn't answer.
  fireEvent.click(view.getByRole("switch", { name: "Tide report" }));
  await waitFor(() => expect(server.writes.length).toBe(1));

  // On Notifications, progress by SMS switched on: the server answers at once.
  fireEvent.click(sms);
  await waitFor(() => expect(server.progress).toEqual(["push", "sms"]));
  // Only the skill's save is still out.
  await waitFor(() => expect(queryClient.isMutating()).toBe(1));

  // The same admin adds Slack in another browser: Notifications shows it after its own short wait.
  server.progress.push("slack");
  applyHint(queryClient, { changed: ["bots"] });
  await clock.pass(3_000);
  await waitFor(() => expect(checked(view, "Progress by Slack")).toBe("true"));
  expect(checked(view, "Progress by SMS")).toBe("true");

  server.writes[0]?.();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
});

test("two saves answered in the same moment still read each list once after them", async () => {
  clock = queryClock();
  const { server } = servingAsTheServer();
  const view = await openSkillsPage();

  fireEvent.click(view.getByRole("switch", { name: "Tide report" }));
  await waitFor(() => expect(server.writes.length).toBe(1));
  fireEvent.click(view.getByRole("switch", { name: "Quote writer" }));
  await waitFor(() => expect(server.writes.length).toBe(2));
  server.reads = { grants: 0, skills: 0, requests: 0 };

  // The server answers both at once: each settles while the other still counts as out.
  server.writes[0]?.();
  server.writes[1]?.();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await clock.pass(LONG_AFTER);
  await everythingIn();

  expect(server.reads).toEqual({ grants: 1, skills: 1, requests: 1 });
  expect(checked(view, "Tide report")).toBe("true");
  expect(checked(view, "Quote writer")).toBe("true");
});

for (const refused of [false, true])
  test(`a switch pressed while another is saving stays where it was pressed when the other is ${refused ? "refused" : "saved"}`, async () => {
    clock = queryClock();
    const { server } = servingAsTheServer();
    const view = await openSkillsPage();
    if (refused) server.refuse.add("tide-report");

    // Tide report, then Quote writer before the server has answered the first.
    fireEvent.click(view.getByRole("switch", { name: "Tide report" }));
    await waitFor(() => expect(server.writes.length).toBe(1));
    fireEvent.click(view.getByRole("switch", { name: "Quote writer" }));
    await waitFor(() => expect(server.writes.length).toBe(2));
    await waitFor(() => expect(checked(view, "Quote writer")).toBe("true"));

    // The server answers the first while it doesn't hold the second yet: whatever is read
    // meanwhile, Quote writer stays on.
    server.writes[0]?.();
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(checked(view, "Quote writer")).toBe("true");
    // Past the run's window, with the second still saving.
    await clock.pass(5_000);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(checked(view, "Quote writer")).toBe("true");
    expect(checked(view, "Tide report")).toBe(refused ? "false" : "true");

    // The second saved: its switch stays on from its answer on, not only once a read lands.
    server.writes[1]?.();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(checked(view, "Quote writer")).toBe("true");
    await everythingIn();
    expect(checked(view, "Quote writer")).toBe("true");
    await clock.pass(LONG_AFTER);
    await everythingIn();
    expect(checked(view, "Quote writer")).toBe("true");
    expect(checked(view, "Tide report")).toBe(refused ? "false" : "true");
  });

test("a refused switch among presses in a row goes back alone, the moment the server says no", async () => {
  clock = queryClock();
  const { server } = servingAsTheServer();
  const view = await openSkillsPage();
  server.refuse.add("tide-report");

  await press(view, server, "Quote writer");
  fireEvent.click(view.getByRole("switch", { name: "Tide report" }));
  await waitFor(() => expect(server.writes.length).toBe(2));
  await waitFor(() => expect(checked(view, "Tide report")).toBe("true"));
  server.writes[1]?.();
  expect(await view.findByRole("alert")).toBeTruthy();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));

  // Back before any list is read again; the one the server took keeps its place.
  expect(checked(view, "Tide report")).toBe("false");
  expect(checked(view, "Quote writer")).toBe("true");

  await clock.pass(LONG_AFTER);
  await everythingIn();
  expect(checked(view, "Tide report")).toBe("false");
  expect(checked(view, "Quote writer")).toBe("true");
});
