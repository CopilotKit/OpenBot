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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { PluginPage } from "@/components/manage/plugin-page";
import { getGetAppTeamGrantsMockHandler } from "@/lib/api/generated/bot-grants/bot-grants.msw";
import type {
  AppsLockDownPreview,
  AppsNarrowing,
  UpdateAppRequest,
} from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  answerAppsApi,
  appPath,
  type TodayServer,
  updateAppBody,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { settleReactWork } from "./settle-react-work";
import { KEY, recordWrites, type SentWrite, teamsApi } from "./team-grants-api";

/**
 * TURNING EVERY BOT OFF SAYS FIRST HOW MANY BOTS LOSE IT (1 Jan 2027). It takes the connector off
 * every Bot it gave it to, an admin's included, since no owner gave it. It used to be a switch that
 * took it at once with nothing said. Where OpenBot says `appsNarrowingPreviewAllChanges`, turning it
 * off asks first, says the count, and its confirm waits for it; turning it on asks nothing. A server
 * that doesn't say is never asked, and the switch works as before.
 *
 * Notion's page in Admin, the real one, on the app's one query client, answered at the API's own
 * addresses.
 */

const NARROWING_PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";

let notion: TodayServer;
let writes: SentWrite[];
let preview: AppsLockDownPreview;
let held: Promise<void> | null;
let release: () => void;
/** What OpenBot can do, held back while set, so the page draws before it knows. */
let capabilitiesHeld: Promise<void> | null;
let answerCapabilities: () => void;

const server = setupServer(
  ...teamsApi(() => []),
  getGetAppTeamGrantsMockHandler(() => ({ teams: [] })),
  http.post(`*${NARROWING_PREVIEW_PATH}`, async () => {
    if (held) await held;
    return HttpResponse.json(preview);
  }),
  // updateApp, as the server keeps what it names.
  http.patch(`*${appPath("notion")}`, async ({ request }) =>
    HttpResponse.json(
      updateAppBody(notion, (await request.json()) as UpdateAppRequest),
    ),
  ),
  // What OpenBot can do, asked only where a test leaves it unknown: held until `answerCapabilities`.
  http.get(`*${DEPLOYMENT_PATH}`, async () => {
    if (capabilitiesHeld) await capabilitiesHeld;
    return HttpResponse.json({
      ...deploymentBody({ edition: "team" }),
      listEntryChanges: true,
      appsNarrowingPreview: true,
      appsNarrowingPreviewAllChanges: true,
    });
  }),
  http.all("*", ({ request }) => {
    const init = { method: request.method };
    const path = new URL(request.url).pathname;
    return (
      answerAppsApi(request.url, init, {
        servers: [notion],
        catalogue: [{ key: "notion", title: "Notion", auth: "user-oauth" }],
      }) ??
      answerBotsList(request.url, init, { visible: [], hidden: [] }) ??
      (path === MY_CONNECTIONS_PATH ? connectionPage([]) : undefined) ??
      (path === APP_ACCESS_REQUESTS_PATH
        ? appAccessRequestsResponse([])
        : undefined) ??
      new HttpResponse(null, { status: 404 })
    );
  }),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  writes = recordWrites(server);
});
beforeEach(() => {
  writes.length = 0;
  notion = {
    id: "notion",
    title: "Notion",
    summary: "Pages and databases.",
    provenance: "first-party",
    hasCredential: true,
    dynamicClient: true,
    ownerGrants: "any",
    everyBot: true,
  };
  preview = { bots: 0, apps: [] };
  held = null;
  release = () => {};
  capabilitiesHeld = null;
  answerCapabilities = () => {};
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/**
 * Notion's page in Admin, on a server that says `appsNarrowingPreviewAllChanges` or doesn't, or,
 * `"loading"`, before the page knows: what OpenBot can do is asked and held until
 * `answerCapabilities()`.
 */
function open(offers: boolean | "loading") {
  if (offers === "loading")
    capabilitiesHeld = new Promise<void>((resolve) => {
      answerCapabilities = resolve;
    });
  else
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      listEntryChanges: true,
      appsNarrowingPreview: true,
      appsNarrowingPreviewAllChanges: offers,
    });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginPage pluginKey="notion" />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

function asked(): AppsNarrowing[] {
  return writes
    .filter((write) => write.path === NARROWING_PREVIEW_PATH)
    .map((write) => write.body as AppsNarrowing);
}

function changes(): SentWrite[] {
  return writes.filter((write) => write.path !== NARROWING_PREVIEW_PATH);
}

function said(element: Element): string {
  return (element.textContent ?? "").replaceAll(" ", " ");
}

const EVERY_BOT = "Give Notion to every Bot";
const TURN_OFF = "Stop giving Notion to every Bot?";

test("turning Every Bot off says first how many Bots lose it, waits for the count, and changes nothing until confirmed", async () => {
  preview = { bots: 5, apps: [{ id: "notion", name: "Notion", bots: 5 }] };
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { view, person } = open(true);
  const toggle = await view.findByRole("switch", { name: EVERY_BOT });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  await person.click(toggle);
  const dialog = await view.findByRole("dialog", { name: TURN_OFF });
  const confirm = () =>
    within(dialog).getByRole("button", {
      name: "Turn off",
    }) as HTMLButtonElement;
  await waitFor(() =>
    expect(asked()).toEqual([{ app: "notion", everyBot: false }]),
  );
  expect(confirm().disabled).toBe(true);

  release();
  await waitFor(() =>
    expect(said(dialog)).toContain(
      "5 Bots lose access to connectors given to every Bot: Notion (5).",
    ),
  );
  await waitFor(() => expect(confirm().disabled).toBe(false));
  expect(changes()).toEqual([]);

  // Cancel changes nothing, and the switch stays on.
  await person.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(changes()).toEqual([]);
  expect(
    view.getByRole("switch", { name: EVERY_BOT }).getAttribute("aria-checked"),
  ).toBe("true");

  // Confirmed: one change, and the switch is off.
  await person.click(view.getByRole("switch", { name: EVERY_BOT }));
  const again = await view.findByRole("dialog", { name: TURN_OFF });
  await waitFor(() => expect(asked()).toHaveLength(2));
  const turnOff = within(again).getByRole("button", {
    name: "Turn off",
  }) as HTMLButtonElement;
  await waitFor(() => expect(turnOff.disabled).toBe(false));
  await person.click(turnOff);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]).toEqual({
    method: "PATCH",
    path: appPath("notion"),
    key: KEY,
    body: { everyBot: false },
  });
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: EVERY_BOT })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
});

test("turning Every Bot on takes nothing, so it asks nothing", async () => {
  notion = { ...notion, everyBot: false };
  const { view, person } = open(true);
  await person.click(await view.findByRole("switch", { name: EVERY_BOT }));
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ everyBot: true });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(asked()).toEqual([]);
});

/** Whether a button can't be pressed, as assistive technology reads it. */
function blocked(button: HTMLElement): boolean {
  return (
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  );
}

/*
 * LOADING ISN'T "NOT OFFERED" (1 Jan 2027). While OpenBot hasn't yet said whether it gives the count,
 * turning Every Bot off asks, and its confirm waits until OpenBot has answered (`asksFirst`).
 */
test("turning Every Bot off before OpenBot has said whether it gives the count asks, and its confirm waits for the answer", async () => {
  const { view, person } = open("loading");
  await person.click(await view.findByRole("switch", { name: EVERY_BOT }));
  const dialog = await view.findByRole("dialog", { name: TURN_OFF });
  const confirm = within(dialog).getByRole("button", { name: "Turn off" });
  expect(blocked(confirm)).toBe(true);
  await person.click(confirm);
  await settleReactWork();
  expect(changes()).toEqual([]);

  answerCapabilities();
  await waitFor(() => expect(blocked(confirm)).toBe(false));
  await person.click(confirm);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ everyBot: false });
});

test("a server that doesn't say appsNarrowingPreviewAllChanges turns Every Bot off at once, never asked for a count", async () => {
  const { view, person } = open(false);
  await person.click(await view.findByRole("switch", { name: EVERY_BOT }));
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ everyBot: false });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(asked()).toEqual([]);
});
