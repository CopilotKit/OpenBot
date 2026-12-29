import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { SharingSections } from "@/components/bot-profile/sharing";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import type { BotAccess, TeamBot } from "@/lib/api/generated/model";
import { type Publication, whoCanUseIt } from "@/lib/bot-access/who-can-use";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { meResponse } from "./accounts-api";
import { botAccessOf, botAccessPath, viewerAccessOf } from "./bot-access-api";
import {
  answerTeamBots,
  noContent,
  publishedTeamBotResponse,
  sentRequest,
  teamBotOf,
  teamBotPath,
} from "./bots-api";
import { settleReactWork } from "./settle-react-work";
import { answerTeamsApi } from "./team-grants-api";

/**
 * Every place that says who can use a Bot gives the same true answer, however it reaches people, and
 * right after a change.
 *
 * Regression, 28 Dec 2026: a Bot published to everyone in the organization still said "Only the
 * owner" at the top of its Sharing tab. The line counted the people and teams it was shared with and
 * read neither its publication nor whether it was open to everyone, and nothing that published a Bot
 * read its access again.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setCurrentOrganization("default");
});
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
});

const EVERYONE = "Everyone in the organization";
const NOBODY = "Only the owner";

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
  viewerAccess: viewerAccessOf("owner"),
};

const alone = botAccessOf(BOT.id, { grants: [] });
const shared = botAccessOf(BOT.id);
const publishedTo = (teamBot: Partial<TeamBot>): TeamBot =>
  teamBotOf(BOT.id, BOT.name, { teams: [], ...teamBot });
const toPeople = (teamBot: Partial<TeamBot>) =>
  publishedTo({ audience: "people", ...teamBot });

/** The server: what is published, and the access it works out from that, as the real one does. */
function serving(state: { published?: TeamBot; access: BotAccess }) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (sent.method === "GET" && path.endsWith("/deployment"))
      return Response.json({
        generativeUi: false,
        botAdmin: true,
        edition: "team",
      });
    if (path === teamBotPath(BOT.id)) {
      if (sent.method === "DELETE") {
        state.published = undefined;
        return noContent();
      }
      const body = sent.body as { audience: TeamBot["audience"] };
      state.published = publishedTo({ audience: body.audience });
      return publishedTeamBotResponse(state.published);
    }
    if (path === botAccessPath(BOT.id))
      return Response.json({
        ...state.access,
        openToEveryone:
          state.access.openToEveryone ||
          (state.published?.visibleToTeam === true &&
            (state.published.audience === "team" ||
              state.published.assignedGroups?.includes("*") === true)),
      });
    const listed = answerTeamBots(
      input,
      init,
      state.published ? [state.published] : [],
    );
    if (listed) return listed;
    const teams = answerTeamsApi(input, init, []);
    if (teams) return teams;
    if (sent.path.includes("/shared-use"))
      return Response.json({ apps: [], pending: [], requests: [] });
    if (path.endsWith("/members"))
      return Response.json({ members: [], nextCursor: null });
    return meResponse({
      user: {
        id: "maya",
        role: "user",
        email: "maya@example.test",
        name: "Maya Chen",
      },
    });
  }) as unknown as typeof fetch;
}

/** The tag the conversation's header, the Bot's panel and the Bots card draw. */
function Tag({ agent }: { agent: AgentProfile }) {
  return <output aria-label="Tag">{String(useBotSharing(agent))}</output>;
}

function draw(agent: AgentProfile = BOT) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <SharingSections agent={agent} />
          <Tag agent={agent} />
        </>
      ),
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The "Shared with" section, by its heading: its line at the top, then a row for each. */
async function sharedWith(view: ReturnType<typeof draw>) {
  const heading = await view.findByRole("heading", { name: "Shared with" });
  const section = heading.closest("section");
  if (!section) throw new Error("Shared with has no section");
  return within(section as HTMLElement);
}

test(
  "publishing to everyone, then unpublishing, changes who can use it without a reload",
  async () => {
    serving({ access: alone });
    const view = draw();
    const user = userEvent.setup({ document });
    const section = await sharedWith(view);
    expect(await section.findByText(NOBODY)).toBeTruthy();
    expect(view.getByText("Only you can use it.")).toBeTruthy();
    await waitFor(() =>
      expect(view.getByLabelText("Tag").textContent).toBe("private"),
    );

    await user.click(view.getByRole("button", { name: /Audience/ }));
    const dialog = await view.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Publish" }));
    // Said at the top, and as a row of its own.
    await waitFor(() => expect(section.getAllByText(EVERYONE)).toHaveLength(2));
    expect(section.queryByText(NOBODY)).toBeNull();
    expect(view.queryByText("Only you can use it.")).toBeNull();
    await waitFor(() =>
      expect(view.getByLabelText("Tag").textContent).toBe("everyone"),
    );

    await user.click(await view.findByRole("button", { name: "Unpublish" }));
    expect(await section.findByText(NOBODY)).toBeTruthy();
    expect(section.queryByText(EVERYONE)).toBeNull();
    await waitFor(() =>
      expect(view.getByLabelText("Tag").textContent).toBe("private"),
    );
  },
  { timeout: 20_000 },
);

test(
  "a Bot shared with a team and not published is never called only yours",
  async () => {
    serving({ access: shared });
    const view = draw();
    const section = await sharedWith(view);
    expect(await section.findByText("1 team, 1 person")).toBeTruthy();
    await waitFor(() =>
      expect(view.getByLabelText("Tag").textContent).toBe("people"),
    );
    expect(view.queryByText("Only you can use it.")).toBeNull();
  },
  { timeout: 20_000 },
);

test(
  "published to named people and teams, each is a row once, beside whoever it's shared with",
  async () => {
    serving({
      access: shared,
      // Ana is shared with as a Bot admin already, and Sales as a User.
      published: toPeople({
        people: ["A@example.test", "bo@example.test"],
        teams: ["sales"],
        groups: ["contractors"],
      }),
    });
    const view = draw();
    const section = await sharedWith(view);
    expect(await section.findByText("1 team, 2 people, 1 group")).toBeTruthy();
    expect(section.getByText("bo@example.test")).toBeTruthy();
    expect(section.getByText("Group contractors")).toBeTruthy();
    expect(section.getAllByText(/^a@example.test$/i)).toHaveLength(1);
    expect(section.getAllByText("Sales")).toHaveLength(1);
  },
  { timeout: 20_000 },
);

test("who can use it, for every way a Bot reaches people", () => {
  const cases: [string, BotAccess, Publication | undefined, string][] = [
    ["private", alone, undefined, NOBODY],
    ["published to everyone", alone, publishedTo({}), EVERYONE],
    ["public", { ...alone, openToEveryone: true }, undefined, EVERYONE],
    [
      "public, and published to a person",
      { ...alone, openToEveryone: true },
      toPeople({ people: ["bo@example.test"] }),
      EVERYONE,
    ],
    [
      "published to people, teams and an old directory group",
      alone,
      toPeople({
        people: ["bo@example.test", "cy@example.test"],
        teams: ["sales"],
        groups: ["contractors"],
      }),
      "1 team, 2 people, 1 group",
    ],
    [
      "published to a person, and assigned to everyone by an admin",
      alone,
      toPeople({ people: ["bo@example.test"], assignedGroups: ["*"] }),
      EVERYONE,
    ],
    [
      "published to a person, and assigned to a team by an admin",
      alone,
      toPeople({ people: ["bo@example.test"], assignedGroups: ["team:ops"] }),
      "1 team, 1 person",
    ],
    ["shared", shared, undefined, "1 team, 1 person"],
    [
      "shared, and published to one of the same people and another",
      shared,
      toPeople({ people: ["a@example.test", "bo@example.test"] }),
      "1 team, 2 people",
    ],
    [
      "published to its own owner",
      alone,
      toPeople({ people: ["Maya@example.test"] }),
      NOBODY,
    ],
    ["published to nobody yet", alone, toPeople({}), NOBODY],
    // Its people can't see it until it has a real name and a description, so nobody else can use it.
    [
      "published to everyone with no description",
      alone,
      publishedTo({ visibleToTeam: false }),
      NOBODY,
    ],
    [
      "assigned to everyone with no description",
      alone,
      toPeople({ visibleToTeam: false, assignedGroups: ["*"] }),
      NOBODY,
    ],
    // Who it reaches is only in its owner's and admins' answer.
    [
      "published to people this reader isn't told",
      alone,
      { audience: "people", visibleToTeam: true },
      "Specific people and teams",
    ],
  ];
  for (const [name, access, published, said] of cases)
    expect([name, whoCanUseIt(access, published)]).toEqual([name, said]);
});
