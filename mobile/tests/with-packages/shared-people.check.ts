/**
 * A shared conversation's people on the phone, driven for real: the generated client, the mutator and the phone's own
 * query cache (src/query-client.ts), against a stand-in server that answers each operation in the shapes the API
 * description gives them and records every request that reaches it. What People and New chat do with each answer is
 * src/shared-conversation/people.ts; the rules they decide by are held in tests/shared-people.test.ts.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { QueryObserver } from "@tanstack/query-core";
import appConfig from "../../app.config";
import type {
  ConversationMember,
  Deployment,
  OrganizationMember,
} from "../../src/api/generated/model";

type Seen = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  headers: Headers;
};
const seen: Seen[] = [];

const ADA: ConversationMember = {
  kind: "person",
  id: "ada",
  name: "Ada",
  email: "ada@example.com",
  creator: true,
};
const GRACE: ConversationMember = {
  kind: "person",
  id: "grace",
  name: "Grace",
  email: "grace@example.com",
  creator: false,
};
const RESEARCH: ConversationMember = {
  kind: "bot",
  id: "research",
  name: "Research",
};
const WRITER: ConversationMember = {
  kind: "bot",
  id: "writer",
  name: "Writer",
};

const person = (
  id: string,
  email: string,
  name: string | null,
  extra: Partial<OrganizationMember> = {},
): OrganizationMember => ({
  id,
  email,
  name,
  image: null,
  role: "member",
  joinedAt: "2026-12-01T09:00:00.000Z",
  removable: true,
  assignableRoles: [],
  ...extra,
});
const ORGANIZATION: OrganizationMember[] = [
  person("ada", "ada@example.com", "Ada"),
  person("grace", "grace@example.com", "Grace"),
  person("lin", "lin@example.com", "Lin Chen"),
  person("new", "", null, { notOpenedYet: true }),
];

/** Who is in each conversation, as the server holds it. */
let conversations = new Map<string, ConversationMember[]>();
/** What getDeployment answers `sharedConversations` as: absent for a server from before them. */
let offeredOnServer: boolean | undefined = true;
/** People the server doesn't offer shared conversations to. */
let unavailable = new Set<string>();
/** An add held until the test lets it answer, to look at the list while it is out. */
let holdAdds: Promise<void> | null = null;

const problem = (status: number, code: string, detail: string) =>
  Response.json(
    { title: detail, detail, code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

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
      query: url.searchParams,
      body,
      headers: request.headers,
    });
    const notOffered = () =>
      problem(
        403,
        "SHARED_CONVERSATIONS_OFF",
        "Shared conversations aren't offered to you.",
      );
    if (path === "/deployment")
      return Response.json({
        edition: "self-hosted",
        ...(offeredOnServer === undefined
          ? {}
          : { sharedConversations: offeredOnServer }),
      } satisfies Partial<Deployment>);
    if (path === "/members" && request.method === "GET") {
      const search = url.searchParams.get("search") ?? "";
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const members = ORGANIZATION.filter(
        (one) =>
          (one.name ?? "").toLowerCase().includes(search) ||
          one.email.includes(search),
      ).slice(0, limit);
      return Response.json({ members, nextCursor: null });
    }
    if (path === "/conversations" && request.method === "POST") {
      const ask = body as {
        botIds: string[];
        shared?: boolean;
        people?: string[];
      };
      if (ask.shared && !offeredOnServer) return notOffered();
      const refused = ask.people?.find((email) => unavailable.has(email));
      if (refused)
        return problem(
          409,
          "SHARED_CONVERSATION_PERSON_UNAVAILABLE",
          "That person can't be in a shared conversation.",
        );
      const id = `made-${conversations.size + 1}`;
      conversations.set(id, [
        ADA,
        ...(ask.people ?? []).flatMap((email) => {
          const one = ORGANIZATION.find((each) => each.email === email);
          return one
            ? [
                {
                  kind: "person" as const,
                  id: one.id,
                  name: one.name,
                  email,
                  creator: false,
                },
              ]
            : [];
        }),
        ...ask.botIds.map((botId) => ({
          kind: "bot" as const,
          id: botId,
          name: botId,
        })),
      ]);
      return Response.json(
        {
          conversation: {
            id,
            name: "New conversation",
            botIds: ask.botIds,
            threadId: `t-${id}`,
            active: true,
            lastMessageAt: null,
            ...(ask.shared ? { shared: true } : {}),
          },
        },
        { status: 201 },
      );
    }
    const members = /^\/conversations\/([^/]+)\/members$/.exec(path);
    if (members) {
      const id = members[1] as string;
      const held = conversations.get(id);
      if (!held)
        return problem(404, "CONVERSATION_NOT_FOUND", "No such conversation.");
      if (request.method === "GET")
        return Response.json({ members: held, nextCursor: null });
      if (!offeredOnServer) return notOffered();
      const { email } = body as { email: string };
      if (holdAdds) await holdAdds;
      if (unavailable.has(email))
        return problem(
          409,
          "SHARED_CONVERSATION_PERSON_UNAVAILABLE",
          "That person can't be in a shared conversation.",
        );
      const one = ORGANIZATION.find((each) => each.email === email);
      if (!one) return problem(400, "VALIDATION_ERROR", "No such person.");
      if (!held.some((each) => each.id === one.id))
        held.push({
          kind: "person",
          id: one.id,
          name: one.name,
          email,
          creator: false,
        });
      return Response.json({ personId: one.id }, { status: 201 });
    }
    const member = /^\/conversations\/([^/]+)\/members\/([^/]+)$/.exec(path);
    if (member && request.method === "DELETE") {
      const held = conversations.get(member[1] as string) ?? [];
      conversations.set(
        member[1] as string,
        held.filter(
          (each) => !(each.kind === "person" && each.id === member[2]),
        ),
      );
      return new Response(null, { status: 204 });
    }
    const bots = /^\/conversations\/([^/]+)\/bots$/.exec(path);
    if (bots && request.method === "POST") {
      if (!offeredOnServer) return notOffered();
      const held = conversations.get(bots[1] as string) ?? [];
      const { botId } = body as { botId: string };
      if (!held.some((each) => each.kind === "bot" && each.id === botId))
        held.push({ kind: "bot", id: botId, name: botId });
      return Response.json({ botId }, { status: 201 });
    }
    const bot = /^\/conversations\/([^/]+)\/bots\/([^/]+)$/.exec(path);
    if (bot && request.method === "DELETE") {
      const held = conversations.get(bot[1] as string) ?? [];
      if (held.filter((each) => each.kind === "bot").length <= 1)
        return problem(
          409,
          "CONVERSATION_LAST_BOT",
          "A shared conversation keeps one Bot at least.",
        );
      conversations.set(
        bot[1] as string,
        held.filter((each) => !(each.kind === "bot" && each.id === bot[2])),
      );
      return new Response(null, { status: 204 });
    }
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
const { queries } = await import("../../src/queries");
const { queryClient } = await import("../../src/query-client");
const { sharedOffered } = await import("../../src/shared-conversation/offered");
const people = await import("../../src/shared-conversation/people");
const rules = await import("../../src/shared-conversation/people-rules");
const { sharedFailureSaid } = await import(
  "../../src/shared-conversation/words"
);

/**
 * Wait for `check` to hold, the phone's cache and the stand-in each answering on their own time. No clock of its own:
 * the test's own limit ends a wait that never holds (scripts/real-clock-bounds.ts), and `what` names it there.
 */
async function until(check: () => boolean, what: string) {
  while (!check()) await Bun.sleep(10);
  return what;
}
const asked = (method: string, path: string) =>
  seen.filter((each) => each.method === method && each.path === path);
/** What the phone holds of a conversation's members now: what People and the conversation screen draw. */
const held = (channelId: string) =>
  queryClient.getQueryData<ConversationMember[]>(
    people.membersKey(channelId),
  ) ?? [];
/** People open on a conversation: its member list read, and watched as a screen watches it. */
async function openPeople(channelId: string) {
  const observer = new QueryObserver(
    queryClient,
    people.membersQuery(channelId),
  );
  const stop = observer.subscribe(() => {});
  await until(
    () => observer.getCurrentResult().status === "success",
    "the members were read",
  );
  return stop;
}

beforeEach(() => {
  seen.length = 0;
  queryClient.clear();
  conversations = new Map([["c1", [ADA, GRACE, RESEARCH, WRITER]]]);
  offeredOnServer = true;
  unavailable = new Set();
  holdAdds = null;
  setSignedInPerson("ada");
});
afterAll(() => {
  queryClient.clear();
  server.stop(true);
});

test("People reads the members under the very key the conversation screen reads them by, so both draw one copy", async () => {
  expect(people.membersKey("c1")).toEqual(["conversations", "c1", "members"]);
  const stop = await openPeople("c1");
  expect(asked("GET", "/conversations/c1/members")).toHaveLength(1);
  expect(seen[0]?.query.get("limit")).toBe("100");
  expect(rules.peopleOf(held("c1")).map((one) => one.userId)).toEqual([
    "ada",
    "grace",
  ]);
  expect(rules.botsOf(held("c1")).map((one) => one.id)).toEqual([
    "research",
    "writer",
  ]);
  stop();
});

describe("adding a person", () => {
  test("their row is in the list from the press, and the members are read again once the server has added them", async () => {
    const stop = await openPeople("c1");
    let answer = () => {};
    holdAdds = new Promise((resolve) => {
      answer = resolve;
    });
    const adding = people.addPerson("c1", {
      userId: "lin",
      email: "lin@example.com",
      name: "Lin Chen",
    });
    await until(
      () => held("c1").some((one) => one.id === "lin"),
      "the row was drawn at the press",
    );
    // Still out: the server hasn't added them yet.
    expect(asked("POST", "/conversations/c1/members")).toHaveLength(1);
    answer();
    await adding;
    const write = asked("POST", "/conversations/c1/members")[0];
    expect(write?.body).toEqual({ email: "lin@example.com" });
    expect(write?.headers.get("idempotency-key")).toBeTruthy();
    expect(write?.headers.get("openbot-capabilities")).toContain(
      "shared-conversations",
    );
    await until(
      () => asked("GET", "/conversations/c1/members").length === 2,
      "the members were read again",
    );
    expect(rules.peopleOf(held("c1")).map((one) => one.userId)).toEqual([
      "ada",
      "grace",
      "lin",
    ]);
    stop();
  });

  test("a person the server won't take comes out of the list again, and only they do, with the reason in the person's words", async () => {
    const stop = await openPeople("c1");
    unavailable = new Set(["lin@example.com"]);
    const failed = await people
      .addPerson("c1", {
        userId: "lin",
        email: "lin@example.com",
        name: "Lin Chen",
      })
      .catch((error: unknown) => error);
    const said = people.failureOf(failed, "");
    expect(said.code).toBe("SHARED_CONVERSATION_PERSON_UNAVAILABLE");
    expect(sharedFailureSaid(said.code, said.message)).toBe(
      "Shared conversations aren't available to that person yet.",
    );
    expect(held("c1").map((one) => one.id)).toEqual([
      "ada",
      "grace",
      "research",
      "writer",
    ]);
    stop();
  });

  test("the field finds the organization's people by the server's search, eight at most, and offers nobody already in it", async () => {
    const found = await people.peopleSearchQuery("e").queryFn();
    const search = asked("GET", "/members")[0];
    expect(search?.query.get("search")).toBe("e");
    expect(search?.query.get("limit")).toBe(String(rules.PEOPLE_OFFERED));
    const inIt = rules.memberKeys(
      rules.peopleOf(conversations.get("c1") ?? []),
    );
    expect(
      found.map((one) => [one.id, rules.addUnavailable(one, inIt, new Set())]),
    ).toEqual([
      ["ada", rules.IN_THIS_CONVERSATION],
      ["grace", rules.IN_THIS_CONVERSATION],
      ["lin", null],
    ]);
    const all = await people.peopleSearchQuery("").queryFn();
    expect(all.find((one) => one.id === "new")).toBeDefined();
    expect(
      rules.addUnavailable(
        all.find((one) => one.id === "new") as OrganizationMember,
        inIt,
        new Set(),
      ),
    ).toBe(rules.NOT_SIGNED_IN);
  });
});

test("taking somebody out keeps their row until the server has, then they're gone and the Chats list is read again", async () => {
  const stop = await openPeople("c1");
  const list = new QueryObserver(queryClient, {
    queryKey: ["conversations", "list", null],
    queryFn: async () => [],
  });
  const stopList = list.subscribe(() => {});
  await until(() => list.getCurrentResult().status === "success", "list");
  const reads = list.getCurrentResult().dataUpdatedAt;
  await people.removePerson("c1", "grace");
  expect(asked("DELETE", "/conversations/c1/members/grace")).toHaveLength(1);
  expect(held("c1").some((one) => one.id === "grace")).toBe(false);
  await until(
    () => list.getCurrentResult().dataUpdatedAt > reads,
    "the Chats list was read again",
  );
  stop();
  stopList();
});

test("a Bot is brought in and taken out by its own operations; the last one stays, and the server says so", async () => {
  conversations.set("c2", [ADA, RESEARCH]);
  const stop = await openPeople("c2");
  await people.addBot("c2", "planner");
  expect(asked("POST", "/conversations/c2/bots")[0]?.body).toEqual({
    botId: "planner",
  });
  await until(
    () => rules.botsOf(held("c2")).some((one) => one.id === "planner"),
    "the Bot is in the list",
  );
  await people.removeBot("c2", "planner");
  expect(asked("DELETE", "/conversations/c2/bots/planner")).toHaveLength(1);
  const last = await people
    .removeBot("c2", "research")
    .catch((error: unknown) => error);
  expect(people.failureOf(last, "").code).toBe("CONVERSATION_LAST_BOT");
  stop();
});

describe("starting a shared conversation from New chat", () => {
  test("sends exactly what To: holds and where it was started from, and answers the new conversation", async () => {
    const plan = rules.startPlan({
      bots: [
        { id: "research", name: "Research", seed: "research", finish: null },
        { id: "writer", name: "Writer", seed: "writer", finish: null },
      ],
      people: [{ email: "grace@example.com", name: "Grace" }],
      offered: true,
      startedFrom: "c1",
    });
    if (plan.kind !== "shared") throw new Error(plan.kind);
    const made = await people.startShared(plan.body);
    const create = asked("POST", "/conversations")[0];
    expect(create?.body).toEqual({
      botIds: ["research", "writer"],
      shared: true,
      people: ["grace@example.com"],
      startedFrom: "c1",
    });
    expect(create?.headers.get("idempotency-key")).toBeTruthy();
    expect(made).toBe("made-2");
    expect(
      rules.peopleOf(conversations.get(made) ?? []).map((one) => one.userId),
    ).toEqual(["ada", "grace"]);
  });

  test("started from a group, To: begins with its people but the person, and its Bots the person can use", async () => {
    const members = await people.membersQuery("c1").queryFn();
    const from = rules.startedFromOf(
      { name: "Launch", botIds: ["research", "writer"], shared: true },
      members,
      [{ id: "research", name: "Research", avatarSeed: "r" }],
      "ada",
    );
    expect(from.people).toEqual([
      { email: "grace@example.com", name: "Grace" },
    ]);
    expect(from.bots.map((one) => one.id)).toEqual(["research"]);
    expect(from.leftOut).toBe(1);
  });
});

describe("somebody shared conversations aren't offered to", () => {
  test.each([
    ["a server from before them", undefined],
    ["a server that doesn't offer them to this person", false],
  ] as const)(
    "on %s, nothing is offered and New chat sends no people",
    async (_name, value) => {
      offeredOnServer = value;
      const deployment = await queryClient.fetchQuery(queries.deployment());
      const offered = sharedOffered(deployment);
      expect(offered).toBe(false);
      // New chat with a person somehow in To: still starts today's group, with no people and nothing shared.
      expect(
        rules.startPlan({
          bots: [
            {
              id: "research",
              name: "Research",
              seed: "research",
              finish: null,
            },
            { id: "writer", name: "Writer", seed: "writer", finish: null },
          ],
          people: [{ email: "grace@example.com", name: "Grace" }],
          offered,
        }),
      ).toEqual({ kind: "group", botIds: ["research", "writer"] });
      expect(asked("GET", "/members")).toHaveLength(0);
    },
  );

  test("a refusal as not offered reads the offer again, so the screens stop offering it", async () => {
    const deployment = new QueryObserver(queryClient, queries.deployment());
    const stop = deployment.subscribe(() => {});
    await until(
      () => deployment.getCurrentResult().status === "success",
      "the offer was read",
    );
    expect(sharedOffered(deployment.getCurrentResult().data)).toBe(true);
    // The server changed its mind since.
    offeredOnServer = false;
    const refused = await people
      .addBot("c1", "planner")
      .catch((error: unknown) => error);
    const said = people.failureOf(refused, "");
    expect(said.code).toBe("SHARED_CONVERSATIONS_OFF");
    expect(sharedFailureSaid(said.code, said.message)).toBe(
      "Shared conversations aren't available to you right now.",
    );
    await until(
      () => sharedOffered(deployment.getCurrentResult().data) === false,
      "the offer was read again",
    );
    stop();
  });
});
