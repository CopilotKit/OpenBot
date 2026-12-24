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
import type { ReactNode } from "react";
import { PluginPage } from "@/components/manage/plugin-page";
import { TeamDetailPage } from "@/components/teams/team-page";
import {
  getGetAppTeamGrantsMockHandler,
  getReplaceAppTeamGrantsMockHandler,
} from "@/lib/api/generated/bot-grants/bot-grants.msw";
import type { Team } from "@/lib/api/generated/model";
import {
  getGetTeamModelsMockHandler,
  getListTeamMembersMockHandler,
  getUpdateTeamMockHandler,
} from "@/lib/api/generated/teams/teams.msw";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { answerAppsApi } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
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
 * A team picker in an organization with hundreds of teams: it never reads the whole organization.
 *
 * It searches the server as the person types, a short page at a time, finds a team far past the
 * first page by part of its name, and names a team already chosen by reading that one team. The
 * server is the API's own shape (`teamsApi`: listTeams searches and pages as the server does, getTeam
 * answers one or 404), and the screens are the real ones, on the app's one query client.
 */

let teams: Team[];
let granted: Record<string, string[]>;
let writes: SentWrite[];
/** Every listTeams request, by the query it sent. */
let listReads: URLSearchParams[];

const ORGANIZATION = "/api/v2/organizations/default";

const server = setupServer(
  ...teamsApi(() => teams),
  getGetAppTeamGrantsMockHandler(({ params }) => ({
    teams: granted[params.appId] ?? [],
  })),
  getReplaceAppTeamGrantsMockHandler(async ({ params, request }) => {
    const body = await request.json();
    granted[params.appId] = body.teams;
    return { teams: body.teams };
  }),
  getListTeamMembersMockHandler(() => ({ members: [], nextCursor: null })),
  getGetTeamModelsMockHandler(() => ({
    models: null,
    updatedBy: null,
    updatedAt: null,
  })),
  getUpdateTeamMockHandler(async ({ params, request }) => {
    const body = await request.json();
    const one = teams.find((candidate) => candidate.id === params.teamId);
    if (!one) return new HttpResponse(null, { status: 404 }) as never;
    one.parentTeamId = body.parentTeamId ?? null;
    return { team: one };
  }),
  // Everything else Notion's page reads: the app, its catalogue entry, Bots, accounts, requests.
  http.all("*", ({ request }) => {
    const init = { method: request.method };
    const path = new URL(request.url).pathname;
    return (
      answerAppsApi(request.url, init, {
        servers: [
          {
            id: "notion",
            title: "Notion",
            summary: "Pages and databases.",
            provenance: "first-party",
            hasCredential: true,
            dynamicClient: true,
          },
        ],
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
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === `${ORGANIZATION}/teams`)
    listReads.push(url.searchParams);
});

/** 250 teams, "Team 001" to "Team 250", in the order they were made. */
function manyTeams(): Team[] {
  return Array.from({ length: 250 }, (_, index) => {
    const number = String(index + 1).padStart(3, "0");
    return team(`team_${number}`, `Team ${number}`);
  });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  writes = recordWrites(server);
});
beforeEach(() => {
  writes.length = 0;
  listReads = [];
  teams = manyTeams();
  granted = { notion: ["team_240"] };
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function open(screen: () => ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: screen }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

/** No listTeams request read the organization whole: each a short page, none a page after it. */
function noWholeRead() {
  for (const query of listReads) {
    expect(Number(query.get("limit"))).toBeLessThanOrEqual(20);
  }
}

test("an app's Teams row names a granted team far past the first page, and its dialog finds any team by typing", async () => {
  const { view, person } = open(() => <PluginPage pluginKey="notion" />);
  const title = await view.findByText("Teams", { selector: "[data-slot]" });
  const row = title.closest("[data-slot=item]") as HTMLElement;
  // Named by reading that one team, never by reading all 250.
  await waitFor(() => expect(row.textContent).toContain("Team 240"));
  expect(listReads).toEqual([]);

  await person.click(row);
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Notion",
  });
  const box = (name: string) =>
    within(dialog).queryByRole("checkbox", { name }) as HTMLElement | null;
  // The granted team first, ticked, though the search hasn't reached it; then a short first page.
  await waitFor(() => expect(box("Team 001")).not.toBeNull());
  expect(box("Team 240")?.getAttribute("aria-checked")).toBe("true");
  expect(box("Team 021")).toBeNull();
  expect(box("Team 237")).toBeNull();

  // Typing part of a name asks the server, which finds a team on its twelfth page.
  await person.type(within(dialog).getByLabelText("Search teams"), "237");
  await waitFor(() => expect(box("Team 237")).not.toBeNull());
  expect(box("Team 001")).toBeNull();
  await person.click(box("Team 237") as HTMLElement);

  // Emptying the search keeps both chosen teams in sight, and Show more reads the next short page.
  // Team 237 is named by what the search found: its own read, held here, is never waited on.
  let answer237 = () => {};
  const held237 = new Promise<void>((resolve) => {
    answer237 = resolve;
  });
  server.use(
    http.get(`*${ORGANIZATION}/teams/team_237`, async () => {
      await held237;
      return HttpResponse.json({
        team: teams.find((one) => one.id === "team_237"),
      });
    }),
  );
  await person.type(
    within(dialog).getByLabelText("Search teams"),
    "{Backspace}{Backspace}{Backspace}",
  );
  await waitFor(() => expect(box("Team 001")).not.toBeNull());
  expect(box("Team 237")?.getAttribute("aria-checked")).toBe("true");
  answer237();
  await person.click(within(dialog).getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(box("Team 021")).not.toBeNull());
  noWholeRead();
  expect(listReads.map((query) => query.get("search") ?? "")).toContain("237");

  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([
    {
      method: "PUT",
      path: appTeamGrantsPath("notion"),
      key: KEY,
      body: { teams: ["team_240", "team_237"] },
    },
  ]);
});

test("a team's parent is chosen by searching, and no team under it is offered at any depth", async () => {
  teams = [
    team("team_sales", "Sales"),
    ...manyTeams(),
    // Under Sales by way of a team whose name the search doesn't match, so the picker reads it.
    { ...team("team_europe", "Europe"), parentTeamId: "team_sales" },
    { ...team("team_dach", "Sales DACH"), parentTeamId: "team_europe" },
    team("team_ops", "Sales Ops"),
    { ...team("team_hr", "Sales HR directory"), source: "directory" },
  ];
  const { view, person } = open(() => <TeamDetailPage teamId="team_sales" />);
  await person.click(await view.findByRole("button", { name: /Parent team/ }));
  const dialog = await view.findByRole("dialog", { name: "Parent team" });
  await person.click(
    within(dialog).getByRole("combobox", { name: "Parent team" }),
  );
  await person.type(await view.findByLabelText("Search teams"), "sales");
  // Never itself, never Sales DACH (under it through Europe), never a directory team.
  await waitFor(() =>
    expect(view.getAllByRole("option").map((one) => one.textContent)).toEqual([
      "Sales Ops",
    ]),
  );
  await person.click(view.getByRole("option", { name: "Sales Ops" }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      method: "PATCH",
      path: `${ORGANIZATION}/teams/team_sales`,
      key: KEY,
      body: { parentTeamId: "team_ops" },
    }),
  );
  noWholeRead();
});
