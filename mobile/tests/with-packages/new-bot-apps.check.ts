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

type Seen = { method: string; path: string; body: unknown };
const seen: Seen[] = [];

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
    seen.push({ method: request.method, path, body });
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
      return Response.json(bot("research"), { status: 201 });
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
const { firstFreeFinish, newBotRequest } = await import(
  "../../src/new-bot-form"
);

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

test("an OpenBot from before the field gets the create as before, and makes the Bot", async () => {
  redesign = undefined;
  const made = await createNewBot(FIELDS);
  expect(made.bot.id).toBe("research");
  expect(sent("/bots")).toEqual(FIELDS);
  const copy = await duplicateNewBot("research");
  expect(copy.bot.id).toBe("research-copy");
  expect(sent("/bots/research/duplicate")).toBeUndefined();
});
