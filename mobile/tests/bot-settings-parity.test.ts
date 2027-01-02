/**
 * The phone's Bot settings rules (src/bot-settings.ts) give the web app's answers, read against the web app's own
 * functions: who a public Bot reaches, the Sharing row's answer, how an assignment names a team, which Bots the
 * hand-off list offers, what a reset deletes, and where a Bot's conversations continue.
 */
import { expect, test } from "bun:test";
import {
  EVERYONE as WEB_EVERYONE,
  assignmentName as webAssignmentName,
} from "../../app/src/components/bot-profile/sharing";
import { resetLines as webResetLines } from "../../app/src/components/bot-profile/manage";
import * as summaries from "../../app/src/lib/agents/bot-summaries";
import { handoffRoster as webHandoffRoster } from "../../app/src/lib/agents/handoff-roster";
import { everyoneIn as webEveryoneIn } from "../../app/src/lib/agents/public-words";
import { botSharing } from "../../app/src/lib/agents/sharing";
import * as teams from "../../app/src/lib/teams/queries";
import type { BotResetCounts, TeamBot } from "../src/api/generated/model";
import * as phone from "../src/bot-settings";

const ORGANIZATIONS = [undefined, "", "  ", "Northwind", " Acme Corp "];

test("who a public Bot reaches is said the same", () => {
  for (const organizationName of ORGANIZATIONS)
    expect(phone.everyoneIn(organizationName)).toBe(
      webEveryoneIn(organizationName === undefined ? {} : { organizationName }),
    );
});

type Published = Pick<
  TeamBot,
  | "audience"
  | "visibleToTeam"
  | "people"
  | "teams"
  | "groups"
  | "assignedGroups"
>;

/** Publications as the Team Bots list answers them. */
const PUBLICATIONS: (Published | undefined)[] = [
  undefined,
  // Published, but not yet visible: it has no real name and description.
  { audience: "team", visibleToTeam: false, people: [], teams: [], groups: [] },
  { audience: "team", visibleToTeam: true, people: [], teams: [], groups: [] },
  {
    audience: "people",
    visibleToTeam: true,
    people: ["grace@northwind.test"],
    teams: ["team_sales"],
    groups: [],
  },
  // Published to named people, and assigned to everyone by an admin.
  {
    audience: "people",
    visibleToTeam: true,
    people: ["grace@northwind.test"],
    teams: [],
    groups: [],
    assignedGroups: ["*"],
  },
  // A directory group from before there were teams.
  {
    audience: "people",
    visibleToTeam: true,
    people: [],
    teams: [],
    groups: ["eng-all"],
  },
  // What a reader who isn't its owner or an admin is told: named people, not who.
  { audience: "people", visibleToTeam: true },
];

/** The web app's Sharing row, from the same publication and Bot. */
function webSharing(
  published: Published | undefined,
  visibility: "public" | "private",
  organizationName?: string,
) {
  const sharing = botSharing(visibility, published);
  const everyone = botSharing("private", published) === "everyone";
  return summaries.sharingSummary(
    sharing,
    visibility === "public" && !everyone,
    organizationName === undefined ? {} : { organizationName },
  );
}

test("the Sharing row says who can use it as the web app's does", () => {
  for (const published of PUBLICATIONS)
    for (const visibility of ["public", "private"] as const)
      for (const organizationName of [undefined, "Northwind"])
        expect(
          phone.sharingSummary(
            published,
            { visibility, viewerAccess: null },
            organizationName,
          ),
        ).toBe(webSharing(published, visibility, organizationName));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a Bot published to named people, none named yet, is not shared, as the web app says", () => {
  const nobodyYet: Published = {
    audience: "people",
    visibleToTeam: true,
    people: [],
    teams: [],
    groups: [],
  };
  expect(
    phone.sharingSummary(nobodyYet, {
      visibility: "private",
      viewerAccess: null,
    }),
  ).toBe(webSharing(nobodyYet, "private"));
});

test("where a Bot's conversations continue is said the same", () => {
  for (const transports of [
    [],
    ["slack"],
    ["sms", "slack", "teams"],
    ["slack", "slack", "teams"],
    ["whatsapp", "slack"],
  ])
    expect(phone.reachSummary(transports)).toBe(
      summaries.reachSummary(transports),
    );
});

test("an assignment names everyone, a team and a directory group as the web app does", () => {
  expect(phone.EVERYONE).toBe(WEB_EVERYONE);
  const known = [
    { id: "team_sales", name: "Sales" },
    { id: "team_ops", name: "Operations" },
  ];
  const named = new Map(
    known.map((team) => [team.id, { ...team, memberCount: 3 }] as const),
  );
  for (const id of ["team_sales", "team_gone", "", "team:odd"]) {
    expect(phone.teamValue(id)).toBe(teams.teamValue(id));
    expect(phone.teamOfValue(phone.teamValue(id))).toBe(
      teams.teamOfValue(teams.teamValue(id)),
    );
  }
  for (const value of [
    "*",
    "team:team_sales",
    "team:team_gone",
    "eng-all",
    "team:",
  ]) {
    expect(phone.teamOfValue(value)).toBe(teams.teamOfValue(value));
    expect(phone.assignmentName(value, known)).toBe(
      webAssignmentName(
        value,
        named as unknown as Parameters<typeof webAssignmentName>[1],
      ),
    );
  }
});

test("the hand-off list offers the same Bots, and counts them the same", () => {
  const bot = (id: string, hidden = false) => ({ id, hidden, name: id });
  const roster = [bot("research"), bot("sales"), bot("finance"), bot("ops")];
  const hidden = [bot("legacy", true), bot("archive", true)];
  for (const reachable of [
    [],
    ["sales"],
    ["sales", "legacy"],
    ["research", "archive", "legacy", "ops"],
  ])
    for (const grantable of [true, false]) {
      const phoneRoster = phone.handoffRoster({
        botId: "research",
        roster,
        hidden,
        handoff: { reachable, grantable },
      });
      const webRoster = webHandoffRoster({
        agentId: "research",
        roster,
        hidden,
        reachable,
        grantable,
      });
      expect(phoneRoster).toEqual(webRoster);
    }
});

test("what a reset deletes is said the same", () => {
  const none: BotResetCounts = {
    conversations: 0,
    memorySources: 0,
    memories: 0,
    routines: 0,
    responsibilities: 0,
    followUps: 0,
    formedMemories: 0,
    backgroundResearch: 0,
    standingApprovals: 0,
  };
  for (const counts of [
    none,
    { ...none, conversations: 1 },
    { ...none, conversations: 12, routines: 1, standingApprovals: 2 },
    {
      conversations: 3,
      memorySources: 1,
      memories: 40,
      routines: 2,
      responsibilities: 1,
      followUps: 5,
      formedMemories: 1,
      backgroundResearch: 2,
      standingApprovals: 1,
    },
  ])
    expect(phone.resetLines(counts)).toEqual(
      webResetLines(counts as Parameters<typeof webResetLines>[0]),
    );
});
