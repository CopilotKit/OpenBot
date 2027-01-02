import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { BotFindings } from "@/components/bot-profile/bot-findings";
import {
  FindingSource,
  useMarkOpened,
} from "@/components/inbox/finding-source";
import { ReconnectAction } from "@/components/inbox/reconnect-action";
import type { CheckInItem, TaskListEntry } from "@/lib/api/generated/model";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { rowAction, rowNote } from "@/lib/inbox/model";
import { attentionOf } from "@/lib/sidebar-layout/review-waits";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  APP_SETUP_PATH,
  appSetupResponse,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { connectionsCall, startResponse } from "./connections-api";
import {
  CHECK_IN_ITEMS_PATH,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * THE THREE INBOX PIECES THE SERVER NOW SERVES, drawn by the real components over a fake of
 * OpenBot's API at the fetch boundary, answering in the API's own shapes:
 *
 * - a finding's source row opens "{app} preview" with what the Bot read there, and its page says
 *   once that the person opened it;
 * - a task stopped on a signed-out app offers Reconnect, which starts that app's sign-in, and reads
 *   Offline in the subthread list, from the server's `reconnect`, never from words;
 * - a Bot's Findings list says where each finding stands: For review, Opened, Dismissed.
 */

let originalOpen: typeof window.open;
beforeAll(() => {
  GlobalRegistrator.register();
  originalOpen = window.open;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  window.open = originalOpen;
  queryClient.clear();
});

type Sent = { method: string; path: string };

function serving(answer: (path: string, method: string) => Response | null) {
  const sent: Sent[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const method = (init?.method ?? "GET").toUpperCase();
    sent.push({ method, path });
    return (
      answer(path, method) ??
      Response.json({ detail: "not served" }, { status: 404 })
    );
  }) as unknown as typeof fetch;
  return sent;
}

async function draw(children: ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <>{children}</>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/inbox/findings/$itemId",
        component: () => null,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/connections/$key",
        component: () => null,
      }),
    ]),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const at = "2026-12-31T09:00:00.000Z";

function finding(overrides: Partial<CheckInItem> = {}): CheckInItem {
  return {
    id: "item-1",
    botId: "inbox",
    checkInId: "check-1",
    title: "Reply to Dana about Friday",
    detail: "Dana asked whether Friday's review still stands.",
    status: "open",
    sourceApp: "Gmail",
    sourceRef: "gmail/search",
    sourceLink: "https://mail.example.test/m/1",
    excerpt: null,
    openedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  } as CheckInItem;
}

/** The finding page's part: the item as its query reads it, said opened, and its source row. */
function Opening({ id }: { id: string }) {
  const item = useQuery(checkInItemQueryOptions(id)).data;
  useMarkOpened(item);
  return item ? <FindingSource item={item} /> : null;
}

test("a finding's source row opens its preview with what the Bot read, and its page says once that it was opened", async () => {
  const excerpt =
    "From: Dana\nCan you confirm Friday's review?\n\nThanks, Dana";
  // The server's item: not opened until the page says so, then opened for good.
  let item = finding({ excerpt });
  const sent = serving((path, method) => {
    if (path !== `${CHECK_IN_ITEMS_PATH}/item-1` && !path.endsWith("/opened"))
      return null;
    if (method === "POST") item = { ...item, openedAt: at };
    return Response.json({ checkInItem: item });
  });
  const view = await draw(<Opening id="item-1" />);

  const row = await view.findByRole("button", { name: /Gmail/ });
  expect(row.getAttribute("aria-haspopup")).toBe("dialog");
  fireEvent.click(row);
  const preview = await view.findByRole("dialog", { name: "Gmail preview" });
  // Its own line breaks kept, as the Bot read them.
  expect(within(preview).getByText(/Can you confirm/).textContent).toBe(
    excerpt,
  );
  expect(
    within(preview)
      .getByRole("link", { name: /Open in Gmail/ })
      .getAttribute("href"),
  ).toBe("https://mail.example.test/m/1");

  await waitFor(() =>
    expect(
      sent.filter((call) => call.path.endsWith("/item-1/opened")),
    ).toHaveLength(1),
  );
  // Opened again later, it isn't said again: the page reads it opened.
  view.unmount();
  await draw(<Opening id="item-1" />);
  await settleReactWork();
  expect(
    sent.filter((call) => call.path.endsWith("/item-1/opened")),
  ).toHaveLength(1);
});

test("a finding with nothing quoted opens its source in the app, and one already opened isn't said again", async () => {
  const sent = serving((path) =>
    path === `${CHECK_IN_ITEMS_PATH}/item-1`
      ? Response.json({ checkInItem: finding({ openedAt: at }) })
      : null,
  );
  const view = await draw(<Opening id="item-1" />);
  const link = await view.findByRole("link", { name: /Gmail/ });
  expect(link.getAttribute("href")).toBe("https://mail.example.test/m/1");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(view.queryByRole("button", { name: /Gmail/ })).toBeNull();
  await settleReactWork();
  expect(sent.filter((call) => call.method === "POST")).toEqual([]);
});

/*
 * FOUND ON STAGING (1.5, E2E 297): the source row drew `sourceRef` as its title, and a seeded finding
 * read "openbot-staging-seed:inbox:open" over "notion". `sourceRef` is what the Bot read it with, never
 * a name: a real check-in writes the tool's ref, an event's id or a tool's name there
 * (proactive/engine.ts on the server). Every value below is one a server has written.
 */
test("a finding's source row names the app and the site, never what the Bot read it with", async () => {
  const refs = [
    "openbot-staging-seed:inbox:open",
    "gmail/search",
    "event:check-1",
    "openbot_read_bot_findings",
    "composio-notion/notion_fetch",
  ];
  const apps: [string | null, string][] = [
    ["notion", "Notion"],
    ["composio-googledocs", "Google Docs"],
    ["Gmail", "Gmail"],
    [null, "notion.so"],
  ];
  for (const sourceRef of refs)
    for (const [sourceApp, named] of apps) {
      serving((path) =>
        path === `${CHECK_IN_ITEMS_PATH}/item-1`
          ? Response.json({
              checkInItem: finding({
                sourceApp,
                sourceRef,
                sourceLink: "https://www.notion.so/Launch-email-0001",
                openedAt: at,
              }),
            })
          : null,
      );
      queryClient.clear();
      const view = await draw(<Opening id="item-1" />);
      const row = await view.findByRole("link");
      expect(row.querySelector(".inbox-finding-where b")?.textContent).toBe(
        named,
      );
      expect(row.textContent).not.toContain(sourceRef);
      view.unmount();
    }
});

const BOT = "sheets-desk";
const SHEETS = "composio-googlesheets";

function stoppedTask(reconnect: TaskListEntry["reconnect"]): TaskListEntry {
  return {
    id: "task:t-1",
    kind: "task",
    state: "needs_you",
    speed: "today",
    title: "Add a Q4 tab to the plan",
    ask: "input",
    bots: [{ id: BOT, name: "Sheets Desk", role: "holder" }],
    reconnect,
  } as unknown as TaskListEntry;
}

test("a task stopped on a signed-out app offers Reconnect, which starts that app's sign-in, and reads Offline in the subthread list", async () => {
  const entry = stoppedTask({ appId: SHEETS, name: "Google Sheets" });
  // From the server's word alone: the same task without it offers nothing of the kind.
  expect(rowAction(entry).label).toBe("Reconnect");
  expect(rowNote(entry)).toBe("Google Sheets is offline");
  expect(attentionOf(entry)).toBe("offline");
  const plain = stoppedTask(null);
  expect(rowAction(plain).label).not.toBe("Reconnect");
  expect(attentionOf(plain)).not.toBe("offline");

  const opened: string[] = [];
  window.open = (() => ({
    opener: {},
    closed: false,
    location: { replace: (next: string) => opened.push(next) },
    close: () => {},
  })) as unknown as typeof window.open;
  const sent = serving((path, method) => {
    if (path === botAppPath(BOT, SHEETS))
      return botAppResponse(
        appAccess({
          key: SHEETS,
          displayName: "Google Sheets",
          state: "reconnect",
        }),
      );
    if (path === APPS_SETTING_PATH) return appsSettingResponse(true);
    if (path === APP_SETUP_PATH) return appSetupResponse("composio");
    if (connectionsCall(path, { method })?.operation === "connect")
      return startResponse({
        authorizationUrl: "https://sheets.test/consent",
      });
    return null;
  });
  const view = await draw(<ReconnectAction entry={entry} />);
  fireEvent.click(
    await view.findByRole("button", { name: "Reconnect Google Sheets" }),
  );
  await waitFor(() => expect(opened).toEqual(["https://sheets.test/consent"]));
  expect(
    sent.some(
      (call) =>
        call.method === "POST" &&
        connectionsCall(call.path, { method: call.method })?.operation ===
          "connect",
    ),
  ).toBe(true);
});

test("an In progress task waiting out a failure that passes says when it tries again, in the person's zone", () => {
  const waiting = {
    state: "being_handled",
    kind: "task",
    ask: "working",
    looksDone: null,
    reconnect: null,
    waitingOn: "working",
    tryingAgainAt: "2026-12-31T15:05:00.000Z",
  } as const;
  const day = {
    timeZone: "America/New_York",
    startsAt: "2026-12-31T05:00:00.000Z",
  } as never;
  expect(rowNote(waiting, day)).toMatch(/^Trying again at 10:05\sAM$/);
  // Not waiting to try again: what it is on, as before.
  expect(rowNote({ ...waiting, tryingAgainAt: null }, day)).not.toMatch(
    /Trying again/,
  );
});

test("a Bot's Findings list says where each finding stands, and opens each in Inbox", async () => {
  serving((path) =>
    path === `${ORGANIZATION_PATH}/bots/inbox/check-in-items`
      ? Response.json({
          checkInItems: [
            finding({ id: "new", title: "Newest" }),
            finding({ id: "seen", title: "Seen", openedAt: at }),
            finding({ id: "begun", title: "Begun", status: "started" }),
            finding({ id: "gone", title: "Gone", status: "dismissed" }),
          ],
          nextCursor: null,
        })
      : null,
  );
  const view = await draw(<BotFindings botId="inbox" />);
  await view.findByText("Newest");
  const rows = [...view.container.querySelectorAll("[data-finding]")];
  expect(
    rows.map((row) => [
      row.getAttribute("data-finding"),
      row.getAttribute("data-finding-state"),
      row.getAttribute("href"),
    ]),
  ).toEqual([
    ["new", "For review", "/inbox/findings/new"],
    ["seen", "Opened", "/inbox/findings/seen"],
    ["begun", "Opened", "/inbox/findings/begun"],
    ["gone", "Dismissed", "/inbox/findings/gone"],
  ]);
  // The state is said on the row, with the app it was found in.
  expect(
    within(rows[3] as HTMLElement).getByText("Dismissed · Gmail"),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: /Show more/ })).toBeNull();
});
