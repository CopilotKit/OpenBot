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
import { SkillTeamGrantsRow } from "@/components/team-grants/team-grants-row";
import type {
  AppsLockDownPreview,
  AppsNarrowing,
  Team,
} from "@/lib/api/generated/model";
import {
  getGetSkillTeamGrantsMockHandler,
  getUpdateSkillTeamGrantsMockHandler,
} from "@/lib/api/generated/skills/skills.msw";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";
import {
  KEY,
  recordWrites,
  type SentWrite,
  skillTeamGrantsPath,
  team,
  teamsApi,
} from "./team-grants-api";

/**
 * TAKING TEAMS OFF A SKILL TAKES IT OFF BOTS, AND THE ADMIN SEES WHO FIRST. Unticking a team in a
 * skill's Teams dialog takes the skill off each Bot whose owner put it there through that team and is
 * in no team still ticked, and ticking the team again gives nothing back. Where the server says
 * `skillsNarrowingPreview`, the save asks first with the same count and the same confirm every
 * narrowing of a connector uses (`BotsLoseAccess`), and Save waits for it. A server that doesn't say
 * is never asked, and the save goes through as before.
 *
 * The skill page's real Teams row, on the app's one query client. The preview, the skill's team grants
 * and the teams are answered at the API's own addresses; the words under test are the count and the
 * skill.
 */

const NARROWING_PREVIEW_PATH =
  "/api/v2/organizations/default/settings/apps/narrowing-preview";
const SKILL = "standup";

let granted: string[];
let teams: Team[];
let writes: SentWrite[];
/** What previewAppsNarrowing answers, or a failed status; held until `release` while `held` is set. */
let preview: AppsLockDownPreview | number;
let held: Promise<void> | null;
let release: () => void;

const server = setupServer(
  ...teamsApi(() => teams),
  getGetSkillTeamGrantsMockHandler(() => ({ teams: granted })),
  getUpdateSkillTeamGrantsMockHandler(async ({ request }) => {
    const { addTeams = [], removeTeams = [] } = await request.json();
    const kept = granted.filter((id) => !removeTeams.includes(id));
    granted = [...kept, ...addTeams.filter((id) => !kept.includes(id))];
    return { teams: granted };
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
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  writes = recordWrites(server);
});
beforeEach(() => {
  writes.length = 0;
  teams = [
    team("team_sales", "Sales"),
    team("team_support", "Support"),
    team("team_finance", "Finance"),
  ];
  granted = ["team_sales", "team_finance"];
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

function holdPreview() {
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
}

/** The skill's Teams row, on a server that says `skillsNarrowingPreview` or doesn't. */
function open(offers: boolean) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listEntryChanges: true,
    appsNarrowingPreview: true,
    skillsNarrowingPreview: offers,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SkillTeamGrantsRow separator="after" skillId={SKILL} title="Standup" />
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

test("a save that takes teams off a skill says first how many Bots lose it, waits for the count, and Back keeps what was ticked", async () => {
  preview = {
    bots: 2,
    apps: [],
    skills: [{ id: SKILL, name: "Standup", bots: 2 }],
  };
  holdPreview();
  const { view, person } = open(true);
  await person.click(await teamsRow(view));
  const teamsDialog = await view.findByRole("dialog", {
    name: "Teams that can use Standup",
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
    name: "Take Standup off a team?",
  });
  const save = () =>
    within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  // Asked about the whole change, as the skill's: the team taken off and the team given it.
  await waitFor(() =>
    expect(asked()).toEqual([
      {
        body: {
          skill: SKILL,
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
      "2 Bots lose access to skills their owners can no longer give: Standup (2).",
    ),
  );
  await waitFor(() => expect(save().disabled).toBe(false));
  // The same words every connector narrowing says: widening again won't give it back.
  expect(said(dialog)).toContain(
    "Giving it to those teams again won't give it back.",
  );
  expect(changes()).toEqual([]);

  // Back returns to the teams as ticked.
  await person.click(within(dialog).getByRole("button", { name: "Back" }));
  const back = await view.findByRole("dialog", {
    name: "Teams that can use Standup",
  });
  const box = (name: string) =>
    within(back).getByRole("checkbox", { name }).getAttribute("aria-checked");
  expect(box("Sales")).toBe("false");
  expect(box("Support")).toBe("true");
  expect(changes()).toEqual([]);

  // Saved again: asked afresh, and saved once confirmed.
  held = null;
  await person.click(within(back).getByRole("button", { name: "Save" }));
  const again = await view.findByRole("dialog", {
    name: "Take Standup off a team?",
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
      path: skillTeamGrantsPath(SKILL),
      key: KEY,
      body: { addTeams: ["team_support"], removeTeams: ["team_sales"] },
    },
  ]);
  expect(granted).toEqual(["team_finance", "team_support"]);
});

test("when the count can't be loaded, taking a team off a skill says so and still lets the admin go on", async () => {
  preview = 500;
  const { view, person } = open(true);
  await person.click(await teamsRow(view));
  const teamsDialog = await view.findByRole("dialog", {
    name: "Teams that can use Standup",
  });
  await person.click(
    within(teamsDialog).getByRole("checkbox", { name: "Sales" }),
  );
  await person.click(within(teamsDialog).getByRole("button", { name: "Save" }));
  const dialog = await view.findByRole("dialog", {
    name: "Take Standup off a team?",
  });
  const alert = await within(dialog).findByRole(
    "alert",
    {},
    { timeout: 8_000 },
  );
  expect(dialog.contains(alert)).toBe(true);
  const confirm = within(dialog).getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  await person.click(confirm);
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ removeTeams: ["team_sales"] });
}, 15_000);

test("a save that only opens a skill to more teams takes nothing, so it asks nothing", async () => {
  const { view, person } = open(true);
  await person.click(await teamsRow(view));
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Standup",
  });
  await person.click(within(dialog).getByRole("checkbox", { name: "Support" }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: skillTeamGrantsPath(SKILL),
      key: KEY,
      body: { addTeams: ["team_support"] },
    },
  ]);
});

test("a server that doesn't say skillsNarrowingPreview takes teams off a skill at once, never asked for a count", async () => {
  const { view, person } = open(false);
  await person.click(await teamsRow(view));
  const dialog = await view.findByRole("dialog", {
    name: "Teams that can use Standup",
  });
  await person.click(within(dialog).getByRole("checkbox", { name: "Sales" }));
  await person.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(asked()).toEqual([]);
  expect(changes()).toEqual([
    {
      method: "PATCH",
      path: skillTeamGrantsPath(SKILL),
      key: KEY,
      body: { removeTeams: ["team_sales"] },
    },
  ]);
});
