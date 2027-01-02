/**
 * Who wrote a shared conversation's line is said the same on the open screen and after a reload, on the phone, whoever
 * went and however they went: through its real reads (the generated client, `readSharedLines`, `readNewestPage`)
 * against a stand-in server that answers as the API describes it. `formerMembers` names everyone a page's lines name
 * who is no longer in it, never a deleted account; a deleted account's lines keep no sender; a person who leaves or is
 * taken out gets a membership line.
 *
 * Found on staging, in the web app: after a member deleted their account, the open screen headed their first line
 * "Someone who left" and their second "Deleted user"; after a reload, both said "Deleted user". The open screen read
 * only what was new, so the lines before kept the sender id they were read with.
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

const ME = "p_ada";
const GONE = "p_ines";
const PEOPLE: Record<string, { name: string; email: string }> = {
  [ME]: { name: "Ada Lovelace", email: "ada@example.com" },
  [GONE]: { name: "Ines Ruiz", email: "ines@example.com" },
};

type Line = {
  id: string;
  role: "person" | "bot" | "system";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string;
  askedBy?: string;
  event?: { action: string; actorId: string; personId?: string };
};

let lines: Line[] = [];
let inIt = new Set<string>();
let deleted = new Set<string>();
let count = 0;

function said(
  role: Line["role"],
  who: string | null,
  text: string,
  more: Partial<Line> = {},
): Line {
  count += 1;
  return {
    id: `m${String(count).padStart(2, "0")}`,
    role,
    personId: role === "system" ? null : who,
    botId: role === "bot" ? "b_helper" : null,
    text,
    status: "completed",
    createdAt: new Date(Date.UTC(2026, 11, 31, 10, count)).toISOString(),
    ...more,
  };
}

function served(line: Line): Line {
  const gone = (id: string | null | undefined) => !!id && deleted.has(id);
  return {
    ...line,
    personId: gone(line.personId) ? null : line.personId,
    ...(gone(line.askedBy) ? { askedBy: undefined } : {}),
  };
}

function namedBy(line: Line): string[] {
  return [
    line.role === "person" ? line.personId : null,
    line.askedBy ?? null,
    line.event?.actorId ?? null,
    line.event?.personId ?? null,
  ].filter((id): id is string => id !== null);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    const path = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    )?.[1];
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
    if (path === "/conversations/c_team/members")
      return Response.json({
        members: [
          { kind: "bot", id: "b_helper", name: "Helper" },
          ...[...inIt].map((id) => ({ kind: "person", id, ...PEOPLE[id] })),
        ],
        nextCursor: null,
      });
    if (path === "/conversations/c_team/messages") {
      let newestFirst = [...lines].reverse().map(served);
      const after = url.searchParams.get("after");
      if (after) {
        const at = newestFirst.findIndex((line) => line.id === after);
        if (at === -1)
          return Response.json({
            messages: newestFirst,
            nextCursor: null,
            after: { messageId: after, found: false },
          });
        newestFirst = newestFirst.slice(0, at);
      }
      const former = [
        ...new Set(
          newestFirst
            .flatMap(namedBy)
            .filter((id) => !inIt.has(id) && !deleted.has(id)),
        ),
      ].map((id) => ({ kind: "person", id, ...PEOPLE[id] }));
      return Response.json({
        messages: newestFirst,
        nextCursor: null,
        ...(after ? { after: { messageId: after, found: true } } : {}),
        ...(former.length ? { formerMembers: former } : {}),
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
const { listConversationMembers } = await import(
  "../../src/api/generated/conversations/conversations"
);
const { readSharedLines } = await import(
  "../../src/shared-conversation/lines-read"
);
const { formerIn, namedPeople } = await import("../../src/conversation-names");
const { senderSaid, personSaid } = await import(
  "../../src/shared-copy/conversation-names"
);

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  setSignedInPerson(ME);
  count = 0;
  inIt = new Set([ME, GONE]);
  deleted = new Set();
  lines = [
    said("person", GONE, "Before"),
    said("bot", GONE, "An answer", { askedBy: GONE }),
    said("person", ME, "Thanks"),
    said("person", GONE, "During"),
    said("bot", GONE, "Another answer", { askedBy: GONE }),
  ];
});

async function members() {
  return (await listConversationMembers(ORGANIZATION_ID, "c_team", {})).members;
}

/** Each person's line headed, and each Bot's reply's "asked by", as the screen says them. */
async function labels(
  page: Awaited<ReturnType<typeof readSharedLines>>,
): Promise<string[]> {
  const who = { me: ME, people: namedPeople(await members(), formerIn(page)) };
  return [...page.messages]
    .reverse()
    .filter((line) => line.role !== "system")
    .map((line) =>
      line.role === "person"
        ? `${line.text}: ${senderSaid(line.personId, who)}`
        : `${line.text}: asked by ${personSaid(line.askedBy, who)}`,
    );
}

const departures: Record<string, () => void> = {
  "left the conversation": () => {
    inIt.delete(GONE);
    lines.push(
      said("system", null, "Ines Ruiz left", {
        event: { action: "left", actorId: GONE },
      }),
    );
  },
  "was taken out": () => {
    inIt.delete(GONE);
    lines.push(
      said("system", null, "Ada Lovelace took Ines Ruiz out", {
        event: { action: "removed", actorId: ME, personId: GONE },
      }),
    );
  },
  "deleted their account": () => {
    inIt.delete(GONE);
    deleted.add(GONE);
  },
};

for (const [kind, depart] of Object.entries(departures))
  test(`somebody who ${kind} is named alike on the open screen and after a reload`, async () => {
    const opened = await readSharedLines(
      "c_team",
      100,
      undefined,
      await members(),
    );
    depart();
    // The open screen reads its members again, then its lines, as the conversation's events read them.
    const live = await readSharedLines("c_team", 100, opened, await members());
    const reloaded = await readSharedLines(
      "c_team",
      100,
      undefined,
      await members(),
    );

    expect(await labels(live)).toEqual(await labels(reloaded));
    const gone =
      kind === "deleted their account" ? "Deleted user" : "Ines Ruiz";
    expect(await labels(reloaded)).toEqual([
      `Before: ${gone}`,
      `An answer: asked by ${gone}`,
      "Thanks: You",
      `During: ${gone}`,
      `Another answer: asked by ${gone}`,
    ]);
  });
