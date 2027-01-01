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
import {
  getGetAppTeamGrantsMockHandler,
  getUpdateAppTeamGrantsMockHandler,
} from "@/lib/api/generated/bot-grants/bot-grants.msw";
import type {
  AppsLockDownPreview,
  AppsNarrowing,
  Team,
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
import {
  appTeamGrantsPath,
  KEY,
  recordWrites,
  type SentWrite,
  team,
  teamsApi,
} from "./team-grants-api";

/**
 * NARROWING WHO MAY GIVE A CONNECTOR TAKES IT OFF BOTS, AND THE ADMIN SEES WHO FIRST. Keeping a
 * connector to admins and taking teams off it each take it off the Bots whose owners can no longer
 * give it, and nothing comes back when it widens again. Where the server says
 * `appsNarrowingPreview`, each asks first, says how many Bots lose which connectors, and its confirm
 * button waits for that count; if the count can't be loaded, it says Bots still lose access. A server
 * that doesn't say is never asked, and the change goes through as before.
 *
 * Notion's page in Admin, the real one, on the app's one query client. The preview, the app's team
 * grants and the teams are answered at the API's own addresses; the words under test are the count
 * and the connectors.
 */

const NARROWING_PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";

let notion: TodayServer;
let granted: Record<string, string[]>;
let teams: Team[];
let writes: SentWrite[];
/** What previewAppsNarrowing answers, or a failed status; held until `release` while `held` is set. */
let preview: AppsLockDownPreview | number;
let held: Promise<void> | null;
let release: () => void;
/** What OpenBot can do, held back while set, so the page draws before it knows. */
let capabilitiesHeld: Promise<void> | null;
let answerCapabilities: () => void;

const server = setupServer(
  ...teamsApi(() => teams),
  getGetAppTeamGrantsMockHandler(({ params }) => ({
    teams: granted[params.appId] ?? [],
  })),
  getUpdateAppTeamGrantsMockHandler(async ({ params, request }) => {
    const { addTeams = [], removeTeams = [] } = await request.json();
    const kept = (granted[params.appId] ?? []).filter(
      (id) => !removeTeams.includes(id),
    );
    granted[params.appId] = [
      ...kept,
      ...addTeams.filter((id) => !kept.includes(id)),
    ];
    return { teams: granted[params.appId] ?? [] };
  }),
  http.post(`*${NARROWING_PREVIEW_PATH}`, async () => {
    if (held) await held;
    return typeof preview === "number"
      ? HttpResponse.json(
          { title: "Something went wrong", status: preview },
          {
            status: preview,
            headers: { "content-type": "application/problem+json" },
          },
        )
      : HttpResponse.json(preview);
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
    });
  }),
  // Everything else the page reads: the app itself, its catalogue entry, Bots, accounts, requests.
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
  };
  teams = [
    team("team_sales", "Sales"),
    team("team_support", "Support"),
    team("team_finance", "Finance"),
  ];
  granted = { notion: ["team_sales", "team_finance"] };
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

function holdPreview() {
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
}

/**
 * Notion's page in Admin, on a server that says `appsNarrowingPreview` or doesn't, or, `"loading"`,
 * before the page knows: what OpenBot can do is asked and held until `answerCapabilities()`.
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
      appsNarrowingPreview: offers,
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

/** Each preview asked, as the server received it. */
function asked(): { body: AppsNarrowing; key: string | null }[] {
  return writes
    .filter((write) => write.path === NARROWING_PREVIEW_PATH)
    .map((write) => ({ body: write.body as AppsNarrowing, key: write.key }));
}

/** Every change the server was asked to make: every write but a preview, which saves nothing. */
function changes(): SentWrite[] {
  return writes.filter((write) => write.path !== NARROWING_PREVIEW_PATH);
}

/** What an element says, a no-break space read as a space. */
function said(element: Element): string {
  return (element.textContent ?? "").replaceAll(" ", " ");
}

const OWNERS_SWITCH = "Let Bot owners give Notion to their Bots";
const KEEP_TO_ADMINS = "Keep Notion to admins?";

test("keeping a connector to admins says first how many Bots lose it, waits for the count, asks afresh, and changes nothing until confirmed", async () => {
  preview = { bots: 2, apps: [{ id: "notion", name: "Notion", bots: 2 }] };
  holdPreview();
  const { view, person } = open(true);
  const toggle = await view.findByRole("switch", { name: OWNERS_SWITCH });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  await person.click(toggle);
  const dialog = await view.findByRole("dialog", { name: KEEP_TO_ADMINS });
  const confirm = () =>
    within(dialog).getByRole("button", {
      name: "Keep to admins",
    }) as HTMLButtonElement;
  // Asked about this connector kept to admins, with its own key, and the button waits for the count.
  await waitFor(() =>
    expect(asked()).toEqual([
      { body: { app: "notion", ownerGrants: "admin" }, key: KEY },
    ]),
  );
  expect(confirm().disabled).toBe(true);
  expect(said(dialog)).not.toContain("Bots lose");

  release();
  await waitFor(() =>
    expect(said(dialog)).toContain(
      "2 Bots lose access to connectors their owners can no longer give: Notion (2).",
    ),
  );
  await waitFor(() => expect(confirm().disabled).toBe(false));
  expect(changes()).toEqual([]);

  // Cancel changes nothing, and the switch stays on.
  await person.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(changes()).toEqual([]);
  expect(
    view
      .getByRole("switch", { name: OWNERS_SWITCH })
      .getAttribute("aria-checked"),
  ).toBe("true");

  // Opened again: the count is asked again, never drawn from the last time.
  held = null;
  preview = { bots: 1, apps: [{ id: "notion", name: "Notion", bots: 1 }] };
  await person.click(view.getByRole("switch", { name: OWNERS_SWITCH }));
  const again = await view.findByRole("dialog", { name: KEEP_TO_ADMINS });
  await waitFor(() => expect(asked()).toHaveLength(2));
  await waitFor(() =>
    expect(said(again)).toContain(
      "1 Bot loses access to connectors their owners can no longer give: Notion (1).",
    ),
  );
  expect(said(again)).not.toContain("2 Bots lose");

  await person.click(
    within(again).getByRole("button", { name: "Keep to admins" }),
  );
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]).toEqual({
    method: "PATCH",
    path: appPath("notion"),
    key: KEY,
    body: { ownerGrants: "admin" },
  });
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: OWNERS_SWITCH })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
});

test("when the count can't be loaded, keeping a connector to admins says so and still lets the admin go on", async () => {
  preview = 500;
  const { view, person } = open(true);
  await person.click(await view.findByRole("switch", { name: OWNERS_SWITCH }));
  const dialog = await view.findByRole("dialog", { name: KEEP_TO_ADMINS });
  const alert = await within(dialog).findByRole(
    "alert",
    {},
    { timeout: 8_000 },
  );
  expect(dialog.contains(alert)).toBe(true);
  const confirm = within(dialog).getByRole("button", {
    name: "Keep to admins",
  }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  await person.click(confirm);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ ownerGrants: "admin" });
}, 15_000);

test("a server that doesn't say appsNarrowingPreview keeps a connector to admins at once, never asked for a count", async () => {
  const { view, person } = open(false);
  await person.click(await view.findByRole("switch", { name: OWNERS_SWITCH }));
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ ownerGrants: "admin" });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(asked()).toEqual([]);
});

/** The Teams row, once it has its answer. */
async function teamsRow(view: ReturnType<typeof render>) {
  const title = await view.findByText("Teams", { selector: "[data-slot]" });
  return title.closest("[data-slot=item]") as HTMLElement;
}

test("a save that takes teams off a connector says first how many Bots lose it, waits for the count, and Back keeps what was ticked", async () => {
  preview = { bots: 4, apps: [{ id: "notion", name: "Notion", bots: 4 }] };
  holdPreview();
  const { view, person } = open(true);
  await person.click(await teamsRow(view));
  const teamsDialog = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  // Sales off, Support on, in one save.
  await person.click(
    within(teamsDialog).getByRole("checkbox", { name: "Sales" }),
  );
  await person.click(
    within(teamsDialog).getByRole("checkbox", { name: "Support" }),
  );
  await person.click(within(teamsDialog).getByRole("button", { name: "Save" }));

  const dialog = await view.findByRole("dialog", {
    name: "Take Notion off a team?",
  });
  const save = () =>
    within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  // Asked about the whole change: the team taken off and the team given it.
  await waitFor(() =>
    expect(asked()).toEqual([
      {
        body: {
          app: "notion",
          removeTeams: ["team_sales"],
          addTeams: ["team_support"],
        },
        key: KEY,
      },
    ]),
  );
  expect(save().disabled).toBe(true);
  release();
  await waitFor(() =>
    expect(said(dialog)).toContain(
      "4 Bots lose access to connectors their owners can no longer give: Notion (4).",
    ),
  );
  await waitFor(() => expect(save().disabled).toBe(false));
  expect(changes()).toEqual([]);

  // Back returns to the teams as ticked.
  await person.click(within(dialog).getByRole("button", { name: "Back" }));
  const back = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  const box = (name: string) =>
    within(back).getByRole("checkbox", { name }).getAttribute("aria-checked");
  expect(box("Sales")).toBe("false");
  expect(box("Support")).toBe("true");
  expect(box("Finance")).toBe("true");
  expect(changes()).toEqual([]);

  // Saved again: asked afresh, and saved once confirmed.
  held = null;
  await person.click(within(back).getByRole("button", { name: "Save" }));
  const again = await view.findByRole("dialog", {
    name: "Take Notion off a team?",
  });
  await waitFor(() => expect(asked()).toHaveLength(2));
  const confirm = within(again).getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  await person.click(confirm);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath("notion"),
      key: KEY,
      body: { addTeams: ["team_support"], removeTeams: ["team_sales"] },
    },
  ]);
  expect(granted.notion).toEqual(["team_finance", "team_support"]);
});

test("a save that only gives a connector to more teams takes nothing, so it asks nothing", async () => {
  const { view, person } = open(true);
  await person.click(await teamsRow(view));
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  await person.click(within(dialog).getByRole("checkbox", { name: "Support" }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath("notion"),
      key: KEY,
      body: { addTeams: ["team_support"] },
    },
  ]);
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
 * both narrowings on a connector's page used to read that as "no count" and went through at once. Now
 * each asks, and its confirm waits until OpenBot has answered (`asksFirst`).
 */
test("keeping a connector to admins before OpenBot has said whether it gives the count asks, and its confirm waits for the answer", async () => {
  const { view, person } = open("loading");
  await person.click(await view.findByRole("switch", { name: OWNERS_SWITCH }));
  const dialog = await view.findByRole("dialog", { name: KEEP_TO_ADMINS });
  const confirm = within(dialog).getByRole("button", {
    name: "Keep to admins",
  });
  expect(blocked(confirm)).toBe(true);
  await person.click(confirm);
  await settleReactWork();
  expect(changes()).toEqual([]);

  answerCapabilities();
  await waitFor(() => expect(blocked(confirm)).toBe(false));
  await person.click(confirm);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ ownerGrants: "admin" });
});

test("a save that takes teams off before OpenBot has said whether it gives the count asks, and its Save waits for the answer", async () => {
  const { view, person } = open("loading");
  await person.click(await teamsRow(view));
  const teamsDialog = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  await person.click(
    within(teamsDialog).getByRole("checkbox", { name: "Sales" }),
  );
  await person.click(within(teamsDialog).getByRole("button", { name: "Save" }));
  const dialog = await view.findByRole("dialog", {
    name: "Take Notion off a team?",
  });
  const save = within(dialog).getByRole("button", { name: "Save" });
  expect(blocked(save)).toBe(true);
  await person.click(save);
  await settleReactWork();
  expect(changes()).toEqual([]);

  answerCapabilities();
  await waitFor(() => expect(blocked(save)).toBe(false));
  await person.click(save);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ removeTeams: ["team_sales"] });
});

test("a server that doesn't say appsNarrowingPreview takes teams off at once, never asked for a count", async () => {
  const { view, person } = open(false);
  await person.click(await teamsRow(view));
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  await person.click(within(dialog).getByRole("checkbox", { name: "Sales" }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath("notion"),
      key: KEY,
      body: { removeTeams: ["team_sales"] },
    },
  ]);
});
