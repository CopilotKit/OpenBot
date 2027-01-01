/**
 * Who a group or shared conversation's lines name, on the phone, through its real reads (the generated client, the
 * mutator, `readNewestPage`) against a stand-in server that answers as OpenBot does, with the new members' and pages'
 * fields (`avatarSeed`, `finish`, `formerMembers`):
 *
 * - somebody who left is named by the name the server gives, on the newest page, on an older one, and after a read of
 *   only what is new: never "Someone who left";
 * - "Someone who left" only for somebody the server names nowhere, and "Deleted user" for a line with no sender;
 * - a Bot somebody else brought in (not in the reader's own Bots list) is drawn in its saved finish with its seed, as
 *   the members list says it; a Bot taken out keeps its own name and finish; the reader's own record of a Bot wins
 *   whole; and a Bot nobody gives a seed is drawn neutral, never from its id.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
const person = (id: string, personId: string | null, minute: number) => ({
  id,
  role: "person",
  personId,
  botId: null,
  text: id,
  status: "completed",
  createdAt: at(minute),
});
const bot = (id: string, botId: string, askedBy: string, minute: number) => ({
  id,
  role: "bot",
  personId: null,
  botId,
  askedBy,
  text: id,
  status: "completed",
  createdAt: at(minute),
});

/** The newest page, newest first: Lin left before it was read; a deleted account's line; a stranger's. */
const NEWEST = [
  bot("m6", "b_colleague", "p_lin", 6),
  person("m5", "p_stranger", 5),
  person("m4", null, 4),
  bot("m3", "b_out", "p_ada", 3),
  person("m2", "p_lin", 2),
];
const NEWEST_FORMER = [
  { kind: "person", id: "p_lin", name: "Lin Chen", email: "lin@example.com" },
  {
    kind: "bot",
    id: "b_out",
    name: "Archivist",
    avatarSeed: "archivist",
    finish: "bronze",
  },
];
/** What was said after m6, once Grace left. */
const NEWER = [
  {
    ...person("m7", null, 7),
    role: "system",
    event: { action: "left", actorId: "p_grace", text: "Grace Hopper left" },
  },
];
/** The page before the newest: Noor, who also left, said it. */
const OLDER = [person("m1", "p_noor", 1)];

let said = "newest";

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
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
    const path = inOrg?.[1];
    if (path === "/conversations/c_team/members")
      return Response.json({
        members: [
          {
            kind: "person",
            id: "p_ada",
            name: "Ada Lovelace",
            email: "ada@example.com",
          },
          // Brought in by Grace: the reader can't use it elsewhere, so it is in no list of theirs.
          {
            kind: "bot",
            id: "b_colleague",
            name: "Forecaster",
            avatarSeed: "forecaster",
            finish: "mint",
          },
          // Their own Bot, which the members list draws one way and their own record another.
          {
            kind: "bot",
            id: "b_mine",
            name: "Planner",
            avatarSeed: "members-seed",
            finish: "mint",
          },
          // A Bot nobody gives a seed or a finish.
          { kind: "bot", id: "b_bare", name: "Bare" },
        ],
        nextCursor: null,
      });
    if (path === "/conversations/c_team/messages") {
      if (url.searchParams.get("cursor") === "older")
        return Response.json({
          messages: OLDER,
          formerMembers: [
            {
              kind: "person",
              id: "p_noor",
              name: null,
              email: "noor@example.com",
            },
          ],
          nextCursor: null,
        });
      if (url.searchParams.get("after"))
        return Response.json({
          messages: said === "newer" ? NEWER : [],
          ...(said === "newer"
            ? {
                formerMembers: [
                  {
                    kind: "person",
                    id: "p_grace",
                    name: "Grace Hopper",
                    email: "grace@example.com",
                  },
                ],
              }
            : {}),
          nextCursor: null,
        });
      return Response.json({
        messages: NEWEST,
        formerMembers: NEWEST_FORMER,
        nextCursor: "older",
      });
    }
    return Response.json(
      { detail: "Not found.", code: "NOT_FOUND", status: 404 },
      { status: 404, headers: { "content-type": "application/problem+json" } },
    );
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

const { setSignedInPerson, ORGANIZATION_ID } = await import("../../src/api");
const { listConversationMembers, listConversationMessages } = await import(
  "../../src/api/generated/conversations/conversations"
);
const { readNewestPage } = await import("../../src/newest-messages");
const { formerIn, namedBots, namedPeople, botsHere } = await import(
  "../../src/conversation-names"
);
const { senderSaid, personSaid } = await import(
  "../../src/shared-copy/conversation-names"
);
const { finishOf, botFinish } = await import("../../src/bot-finish");

beforeEach(() => {
  said = "newest";
  setSignedInPerson("p_ada");
});
afterAll(() => {
  server.stop(true);
});

const ME = "p_ada";
/** The reader's own Bots list: their own Planner, drawn their way; not Grace's Forecaster. */
const OWN = [
  { id: "b_mine", name: "Planner", avatarSeed: "planner", finish: "bronze" },
];

async function members() {
  return (await listConversationMembers(ORGANIZATION_ID, "c_team", {})).members;
}

test("somebody who left is named as the server names them, and the fallback only says who it names nowhere", async () => {
  const page = await readNewestPage("c_team", { limit: 50 }, undefined);
  const who = { me: ME, people: namedPeople(await members(), formerIn(page)) };
  const sender = (id: string) =>
    senderSaid(page.messages.find((line) => line.id === id)?.personId, who);
  expect(sender("m2")).toBe("Lin Chen");
  expect(sender("m4")).toBe("Deleted user");
  expect(sender("m5")).toBe("Someone who left");
  // What Lin asked keeps her name too.
  expect(personSaid("p_lin", who)).toBe("Lin Chen");
  expect(personSaid(ME, who)).toBe("you");
});

test("read again for only what is new, those who left before and since are both named", async () => {
  const held = await readNewestPage("c_team", { limit: 50 }, undefined);
  said = "newer";
  const now = await readNewestPage("c_team", { limit: 50 }, held);
  expect(now.messages[0]?.id).toBe("m7");
  const people = namedPeople(await members(), formerIn(now));
  expect(people.get("p_grace")).toBe("Grace Hopper");
  expect(people.get("p_lin")).toBe("Lin Chen");
  // Nothing new keeps the very page held, so nothing on screen redraws.
  said = "none";
  expect(await readNewestPage("c_team", { limit: 50 }, now)).toBe(now);
});

test("an older page names who left before it, by address where they have no name", async () => {
  const newest = await readNewestPage("c_team", { limit: 50 }, undefined);
  const older = await listConversationMessages(ORGANIZATION_ID, "c_team", {
    limit: 50,
    cursor: newest.nextCursor ?? "",
  });
  const people = namedPeople(await members(), formerIn(newest, older));
  expect(senderSaid(older.messages[0]?.personId, { me: ME, people })).toBe(
    "noor@example.com",
  );
});

test("a Bot somebody else brought in is drawn in its saved finish with its seed; one taken out keeps its own", async () => {
  const page = await readNewestPage("c_team", { limit: 50 }, undefined);
  const listed = await members();
  const ids = listed.filter((one) => one.kind === "bot").map((one) => one.id);
  const bots = namedBots(ids, listed, formerIn(page), OWN, "Bot");
  const drawn = (id: string) => {
    const one = bots.get(id);
    return one
      ? finishOf({ id, avatarSeed: one.seed, finish: one.finish })
      : null;
  };

  // Grace's Forecaster, which the reader has no record of: its seed and saved finish, never the blank orb.
  expect(bots.get("b_colleague")).toMatchObject({
    name: "Forecaster",
    seed: "forecaster",
    finish: "mint",
    here: true,
  });
  expect(drawn("b_colleague")).toEqual(botFinish("forecaster", "mint"));
  // Taken out, its lines keep its name and its own finish.
  expect(bots.get("b_out")).toMatchObject({
    name: "Archivist",
    seed: "archivist",
    finish: "bronze",
    here: false,
  });
  // The reader's own record wins whole: never its seed with the members list's finish.
  expect(bots.get("b_mine")).toMatchObject({
    seed: "planner",
    finish: "bronze",
  });
  // Nobody gives a seed: neutral, never a colour worked out from its id.
  expect(bots.get("b_bare")?.seed).toBeNull();
  expect(drawn("b_bare")).toBeNull();
  // Those in it now, in the members list's order; the one taken out isn't offered.
  expect(botsHere(bots).map((one) => one.id)).toEqual([
    "b_colleague",
    "b_mine",
    "b_bare",
  ]);
});

test("a server from before these fields names nobody who left: the fallback says them", async () => {
  const people = namedPeople(await members(), formerIn({ messages: [] }));
  expect(senderSaid("p_lin", { me: ME, people })).toBe("Someone who left");
  const bots = namedBots(["b_plan"], undefined, undefined, undefined, "Bot");
  expect(bots.get("b_plan")).toMatchObject({ name: "Bot", seed: null });
});
