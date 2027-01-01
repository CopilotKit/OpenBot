/**
 * A new Bot starts with none of the person's apps (src/new-bot-apps.ts), driven for real: the generated client, the
 * mutator and the phone's query cache, against a stand-in server that records each request's body. The stand-in takes
 * createBot's and duplicateBot's bodies as the API does, closed: an OpenBot from before `connectedApps` (one that
 * leaves `redesign` out of getDeployment) refuses a create that carries it, so the phone must not send it there.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";
import type {
  CreateBotRequest,
  Deployment,
} from "../../src/api/generated/model";

type Seen = {
  method: string;
  path: string;
  body: unknown;
  key: string | null;
};
const seen: Seen[] = [];

/** Skills the person can see, as listSkills answers them. */
let visibleSkills: { slug: string; instructions: string }[] = [];
/** Slugs held by a skill the person can't see: a save under one is refused. */
let heldElsewhere = new Set<string>();
/** Apps whose first give the server fails as busy, once each. */
let busyOnce = new Set<string>();

/** What getDeployment answers `redesign` as: absent for an OpenBot from before the new design's server. */
let redesign: boolean | undefined;

const problem = (status: number, code: string, detail: string) =>
  Response.json(
    { title: detail, detail, code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const bot = (id: string) => ({
  bot: { id, name: "Research", title: "Finds things", visibility: "private" },
});

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return problem(404, "NOT_FOUND", "Not found.");
    const path = inOrg[1] as string;
    const text = await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    seen.push({
      method: request.method,
      path,
      body,
      key: request.headers.get("idempotency-key"),
    });
    const given = /^\/bots\/research\/apps\/([^/]+)\/give$/.exec(path);
    if (given && request.method === "POST") {
      const app = given[1] as string;
      if (busyOnce.delete(app))
        return problem(503, "UNAVAILABLE", "Busy. Try again.");
      return Response.json({ appId: app, given: true });
    }
    if (path === "/skills" && request.method === "GET")
      return Response.json({
        skills: visibleSkills.map((skill) => ({
          ...skill,
          title: skill.slug,
          summary: "",
          tools: [],
          usableOnYourBots: true,
        })),
        nextCursor: null,
      });
    const skill = /^\/skills\/([^/]+)$/.exec(path);
    if (skill && request.method === "PUT") {
      const slug = skill[1] as string;
      if (heldElsewhere.has(slug))
        return problem(403, "PERMISSION_DENIED", "That skill isn't yours.");
      return Response.json({ ...(body as object), slug });
    }
    if (
      /^\/bots\/research\/grants\/[^/]+$/.test(path) &&
      request.method === "PUT"
    )
      return Response.json({ granted: true });
    if (path === "/deployment")
      return Response.json({
        edition: "self-hosted",
        ...(redesign === undefined ? {} : { redesign }),
      } satisfies Partial<Deployment>);
    const known = redesign !== undefined;
    const carries =
      typeof body === "object" && body !== null && "connectedApps" in body;
    // A closed body: a server from before the field refuses it, as additionalProperties: false does.
    if (carries && !known)
      return problem(400, "VALIDATION_ERROR", "Unknown field connectedApps.");
    if (path === "/bots" && request.method === "POST") {
      // The API's limits, in characters as it counts them (one per code point).
      const fields = body as Record<string, unknown>;
      const over = (field: string, most: number) =>
        Array.from(String(fields[field] ?? "")).length > most;
      if (
        over("name", 80) ||
        over("title", 120) ||
        over("roleDescription", 5000)
      )
        return problem(400, "VALIDATION_ERROR", "Too long.");
      /*
       * What the server keeps, as it keeps it: a Bot runs on `roleDescription`. `instructions` is kept only for the
       * starter Bot, so a Bot made here comes back without it.
       */
      return Response.json(
        {
          bot: {
            ...bot("research").bot,
            name: fields.name,
            title: fields.title,
            roleDescription: fields.roleDescription,
          },
        },
        { status: 201 },
      );
    }
    if (path === "/bots/research/duplicate" && request.method === "POST")
      return Response.json(bot("research-copy"), { status: 201 });
    return problem(404, "NOT_FOUND", "Not found.");
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { createNewBot, duplicateNewBot } = await import(
  "../../src/new-bot-apps"
);
const {
  firstFreeFinish,
  makerGroups,
  newBotRequest,
  todaysNewBotRequest,
  withTemplate,
} = await import("../../src/new-bot-form");
const { giveNewBotApps, offerTemplateSkills } = await import(
  "../../src/new-bot-settle"
);
const { BOT_TEMPLATES } = await import("../../src/shared-copy/bot-templates");

const FIELDS = {
  name: "Research",
  title: "Finds things",
  roleDescription: "Finds things",
  visibility: "private" as const,
};

/** The body of the one write to `path`. */
const sent = (path: string) =>
  seen.find((each) => each.method === "POST" && each.path === path)?.body;

beforeEach(() => {
  seen.length = 0;
  visibleSkills = [];
  heldElsewhere = new Set();
  busyOnce = new Set();
  queryClient.clear();
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

test("a new Bot and a copy start with none of the person's apps, in the one create", async () => {
  for (const offered of [true, false]) {
    redesign = offered;
    seen.length = 0;
    queryClient.clear();
    const made = await createNewBot(FIELDS);
    expect(made.bot.id).toBe("research");
    expect(sent("/bots")).toEqual({ ...FIELDS, connectedApps: "none" });
    const copy = await duplicateNewBot("research");
    expect(copy.bot.id).toBe("research-copy");
    expect(sent("/bots/research/duplicate")).toEqual({
      connectedApps: "none",
    });
    // Nothing is given or taken back after: the create and the copy are the only writes.
    expect(seen.filter((each) => each.method !== "GET")).toHaveLength(2);
  }
});

test("the new design's New Bot makes the Bot the web app makes, in the finish chosen, with no apps", async () => {
  redesign = true;
  const bots = [
    { name: "Growth Analyst", avatarSeed: "a", finish: "ruby" },
    { name: "Sales", avatarSeed: "b", finish: "red" },
  ];
  const chosen = firstFreeFinish(bots);
  expect(chosen).toBe("orange");
  // Instructions left empty: the Bot runs on the default line, under "Powered by OpenBot".
  const blank = newBotRequest(
    { name: "  Research   desk ", instructions: "  ", finish: chosen },
    bots,
  );
  expect(blank.errors).toEqual({});
  await createNewBot(blank.request as CreateBotRequest);
  expect(sent("/bots")).toEqual({
    name: "Research desk",
    title: "Powered by OpenBot",
    roleDescription:
      "Keep answers concise. Ask me before making changes or sharing anything.",
    visibility: "private",
    harness: "langgraph-ts",
    finish: "orange",
    connectedApps: "none",
  });
  // What the person writes is what it runs on, all of it, as the server counts it.
  seen.length = 0;
  const written = "🤖".repeat(5000);
  const full = newBotRequest(
    { name: "Research", instructions: written, finish: "gold" },
    [],
  );
  await createNewBot(full.request as CreateBotRequest);
  expect(sent("/bots")).toMatchObject({
    roleDescription: written,
    finish: "gold",
  });
  expect(
    newBotRequest(
      { name: "Research", instructions: `${written}!`, finish: "gold" },
      [],
    ),
  ).toEqual({
    errors: { instructions: "What it does must be 5000 characters or fewer." },
    request: null,
  });
  // A name one of the person's Bots has, whatever its case, is refused before anything is sent.
  expect(
    newBotRequest(
      { name: "growth analyst", instructions: "", finish: "gold" },
      bots,
    ).errors,
  ).toEqual({ name: "That name is in use. Choose a different one." });
});

test("New Bot's rows do the real thing: model, who can use it, the computer, the apps and a template's skills", async () => {
  redesign = true;
  const template = BOT_TEMPLATES.find((one) => one.id === "status-update");
  if (!template) throw new Error("The Status Update template is gone.");
  const [standup, blocker] = template.skills;
  if (!standup || !blocker) throw new Error("Status Update lost a skill.");
  // Filled from the template: its name (numbered, as the person has one) and instructions, in its colour.
  const bots = [{ name: "Status Update", avatarSeed: "a", finish: "ruby" }];
  const fill = withTemplate(
    { name: "", instructions: "", finish: "orange" },
    template,
    bots,
    false,
  );
  expect(fill).toEqual({
    name: "Status Update 2",
    instructions: template.instructions,
    finish: template.finish,
  });
  // A model from the Model screen, Organization, and a computer of its own.
  const model = makerGroups({
    provider: "anthropic",
    source: "anthropic",
    exposure: "all",
    default: "claude-sonnet",
    models: [
      { id: "claude-sonnet", label: "Claude Sonnet", vendor: "anthropic" },
      { id: "gpt", label: "GPT", vendor: "openai" },
    ],
    choosable: true,
    listed: true,
    imageModels: [],
    imageModel: null,
  }).find((group) => group.maker === "OpenAI")?.models[0];
  expect(model?.label).toBe("GPT");
  const made = newBotRequest(
    {
      ...fill,
      model: model?.saved ?? null,
      visibility: "public",
      isolated: true,
    },
    bots,
    { personal: false, isolatedBots: true },
  );
  const bot = await createNewBot(made.request as CreateBotRequest);
  expect(sent("/bots")).toEqual({
    name: "Status Update 2",
    title: "Powered by OpenBot",
    roleDescription: template.instructions,
    visibility: "public",
    harness: "langgraph-ts",
    finish: template.finish,
    isolated: true,
    defaultModel: { model: "gpt", effort: null },
    connectedApps: "none",
  });
  // The apps turned on are given to it; one the server was too busy for is given again with the same key.
  busyOnce = new Set(["gmail"]);
  const apps = await giveNewBotApps(bot.bot.id, ["routines", "gmail"]);
  expect(apps.notGiven).toEqual([]);
  const gmail = seen.filter(
    (each) => each.path === "/bots/research/apps/gmail/give",
  );
  expect(gmail).toHaveLength(2);
  expect(gmail[0]?.key).toBeTruthy();
  expect(gmail[1]?.key).toBe(gmail[0]?.key as string);
  // The template's skills go on it: one whose slug somebody else holds under the next free slug, never over theirs,
  // and one the person already has with the template's words offered as it is, not saved again.
  heldElsewhere = new Set([standup.slug]);
  visibleSkills = [{ slug: blocker.slug, instructions: blocker.instructions }];
  const places = await offerTemplateSkills(bot.bot.id, template.skills);
  expect(places).toEqual([
    { wanted: standup.slug, slug: `${standup.slug}-2`, reused: false },
    { wanted: blocker.slug, slug: blocker.slug, reused: true },
  ]);
  const writes = seen
    .filter((each) => each.method === "PUT")
    // The grant's id goes in the address encoded (`skill%3Astandup-2`), as the server reads it.
    .map((each) => decodeURIComponent(each.path));
  expect(writes).toEqual([
    `/skills/${standup.slug}`,
    `/skills/${standup.slug}-2`,
    `/bots/research/grants/skill:${standup.slug}-2`,
    `/bots/research/grants/skill:${blocker.slug}`,
  ]);
  // The personal edition: always private, and no computer of its own.
  expect(
    newBotRequest({ ...fill, visibility: "public", isolated: true }, bots, {
      personal: true,
      isolatedBots: false,
    }).request,
  ).toMatchObject({ visibility: "private" });
  expect(
    newBotRequest({ ...fill, visibility: "public", isolated: true }, bots, {
      personal: true,
      isolatedBots: false,
    }).request,
  ).not.toHaveProperty("isolated");
});

test("today's New Bot keeps what the person types in Instructions: the Bot runs on it", async () => {
  redesign = false;
  const made = await createNewBot(
    todaysNewBotRequest({
      name: " Research ",
      title: " Finds things ",
      instructions: " Check the calendar first. Leave the CRM alone. ",
    }),
  );
  // The server's answer is what the Bot runs on: the Instructions as typed, and "What it does" under its name.
  expect(made.bot).toMatchObject({
    name: "Research",
    title: "Finds things",
    roleDescription: "Check the calendar first. Leave the CRM alone.",
  });
  // Left empty, it runs on what it does, as before.
  const plain = await createNewBot(
    todaysNewBotRequest({
      name: "Research",
      title: "Finds things",
      instructions: "  ",
    }),
  );
  expect(plain.bot.roleDescription).toBe("Finds things");
});

test("an OpenBot from before the field gets the create as before, and makes the Bot", async () => {
  redesign = undefined;
  const made = await createNewBot(FIELDS);
  expect(made.bot.id).toBe("research");
  expect(sent("/bots")).toEqual(FIELDS);
  const copy = await duplicateNewBot("research");
  expect(copy.bot.id).toBe("research-copy");
  expect(sent("/bots/research/duplicate")).toBeUndefined();
});
