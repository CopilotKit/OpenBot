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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { AppTeamGrantsRow } from "@/components/team-grants/team-grants-row";
import {
  getGetAppTeamGrantsMockHandler,
  getUpdateAppTeamGrantsMockHandler,
} from "@/lib/api/generated/bot-grants/bot-grants.msw";
import type {
  AppsLockDownPreview,
  AppsNarrowing,
  Team,
} from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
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
 * GIVING A CONNECTOR ITS FIRST TEAMS TAKES IT OFF BOTS, AND THE ADMIN SEES WHO FIRST. A connector no
 * team has is open to every owner; ticking its first teams keeps it to those teams' people, so it
 * comes off each Bot whose owner is in none of them, and taking the teams off again gives nothing
 * back. Where the server says `appsNarrowingPreviewFirstTeams`, the save asks first with the same
 * count and the same confirm every narrowing uses (`BotsLoseAccess`), and Save waits for it. A server
 * that doesn't say is never asked, and the save goes through as before. Adding a team to a connector
 * some team already has takes nothing, so it asks nothing.
 *
 * The connector page's real Teams row, on the app's one query client, answered at the API's own
 * addresses; the words under test are the count and the connector.
 */

const NARROWING_PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";
const APP = "composio-slack";

let granted: string[];
let teams: Team[];
let writes: SentWrite[];
/** What previewAppsNarrowing answers; held until `release` while `held` is set. */
let preview: AppsLockDownPreview;
let held: Promise<void> | null;
let release: () => void;

const server = setupServer(
  ...teamsApi(() => teams),
  getGetAppTeamGrantsMockHandler(() => ({ teams: granted })),
  getUpdateAppTeamGrantsMockHandler(async ({ request }) => {
    const { addTeams = [], removeTeams = [] } = await request.json();
    const kept = granted.filter((id) => !removeTeams.includes(id));
    granted = [...kept, ...addTeams.filter((id) => !kept.includes(id))];
    return { teams: granted };
  }),
  http.post(`*${NARROWING_PREVIEW_PATH}`, async () => {
    if (held) await held;
    return HttpResponse.json(preview);
  }),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  writes = recordWrites(server);
});
beforeEach(() => {
  writes.length = 0;
  teams = [team("team_sales", "Sales"), team("team_support", "Support")];
  granted = [];
  preview = { bots: 0, apps: [] };
  held = null;
  release = () => {};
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

/** The connector's Teams row, on a server that says `appsNarrowingPreviewFirstTeams` or doesn't. */
function open(offers: boolean) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listEntryChanges: true,
    appsNarrowingPreview: true,
    appsNarrowingPreviewFirstTeams: offers,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AppTeamGrantsRow appId={APP} separator="after" title="Slack" />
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

/** The Teams row, once it has its answer. */
async function teamsRow(view: ReturnType<typeof render>) {
  const title = await view.findByText("Teams", { selector: "[data-slot]" });
  return title.closest("[data-slot=item]") as HTMLElement;
}

/** Opens the Teams dialog, ticks these teams, and presses Save. */
async function tickAndSave(
  opened: ReturnType<typeof open>,
  ...names: string[]
) {
  const { view, person } = opened;
  await person.click(await teamsRow(view));
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Slack",
  });
  for (const name of names)
    await person.click(within(dialog).getByRole("checkbox", { name }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
}

test("giving a connector its first team says first how many Bots lose it, waits for the count, and saves once confirmed", async () => {
  preview = { bots: 1, apps: [{ id: APP, name: "Slack", bots: 1 }] };
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const opened = open(true);
  const { view, person } = opened;
  await tickAndSave(opened, "Sales");

  const dialog = await view.findByRole("dialog", {
    name: "Give Slack to a team?",
  });
  const save = () =>
    within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  // Asked about the teams given alone, as the connector's first.
  await waitFor(() =>
    expect(asked()).toEqual([
      { body: { app: APP, addTeams: ["team_sales"] }, key: KEY },
    ]),
  );
  // Save waits for the count.
  expect(save().disabled).toBe(true);
  expect(changes()).toEqual([]);
  release();
  await waitFor(() => expect(said(dialog)).toContain("Slack (1)"));
  await waitFor(() => expect(save().disabled).toBe(false));

  await person.click(save());
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath(APP),
      key: KEY,
      body: { addTeams: ["team_sales"] },
    },
  ]);
  expect(granted).toEqual(["team_sales"]);
});

test("adding a team to a connector some team already has takes nothing, so it asks nothing", async () => {
  granted = ["team_sales"];
  const opened = open(true);
  await tickAndSave(opened, "Support");
  await waitFor(() => expect(opened.view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath(APP),
      key: KEY,
      body: { addTeams: ["team_support"] },
    },
  ]);
});

test("a server that doesn't say appsNarrowingPreviewFirstTeams gives a connector its first team at once, never asked for a count", async () => {
  const opened = open(false);
  await tickAndSave(opened, "Sales");
  await waitFor(() => expect(opened.view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: appTeamGrantsPath(APP),
      key: KEY,
      body: { addTeams: ["team_sales"] },
    },
  ]);
});
