import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { personSaid, senderSaid } from "@openbot/shared/conversation-names";
import {
  type GroupConversation,
  groupKeys,
  groupQueryOptions,
  membersChanged,
  namedPeople,
} from "@/lib/groups";
import { liveNow, resync } from "@/lib/live/resync";
import { queryClient } from "@/query-client";
import { conversationPath } from "./conversations-api";

/**
 * WHO WROTE A LINE IS SAID THE SAME LIVE AND AFTER A RELOAD, WHOEVER WENT AND HOWEVER THEY WENT.
 *
 * Found on staging: a member deleted their account while another member had the conversation open.
 * After the socket came back, that member's screen headed the gone person's first line "Someone who
 * left" and their second "Deleted user"; after a reload, both read "Deleted user". The open screen
 * read only what was new after the newest settled line, so the lines before it kept the sender id
 * they were read with, a person the server no longer names anywhere; a fresh load reads those lines
 * with no sender, as the API says a deleted account's lines are kept.
 *
 * The server here answers as the API describes `listConversationMembers` and
 * `listConversationMessages`: newest first, `after` for what follows a line; `formerMembers` names
 * everyone a page's lines name who is no longer in it (the sender, who asked, a membership line's
 * actor and person), but never a deleted account; a deleted account's lines keep no sender; a person
 * who leaves or is taken out gets a membership line.
 */

const CHANNEL = "group-departures";
const BOT = "helper";
const ME = "me";
const GONE = "ines";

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

type Person = { kind: "person"; id: string; name: string; email: string };

const PEOPLE: Record<string, Person> = {
  [ME]: { kind: "person", id: ME, name: "Me", email: "me@example.test" },
  [GONE]: { kind: "person", id: GONE, name: "Ines", email: "ines@example.test" },
};

let lines: Line[] = [];
let inIt = new Set<string>();
let deleted = new Set<string>();
let originalFetch: typeof fetch;
let at = 0;

function said(
  role: Line["role"],
  who: string | null,
  text: string,
  more: Partial<Line> = {},
): Line {
  at += 1;
  return {
    id: `line-${String(at).padStart(3, "0")}`,
    role,
    personId: role === "bot" ? who : role === "person" ? who : null,
    botId: role === "bot" ? BOT : null,
    text,
    status: "completed",
    createdAt: new Date(Date.UTC(2026, 11, 1) + at * 1000).toISOString(),
    ...more,
  };
}

/** The people a line names, as `formerMembers` counts them. */
function namedBy(line: Line): string[] {
  return [
    line.role === "person" ? line.personId : null,
    line.askedBy ?? null,
    line.event?.actorId ?? null,
    line.event?.personId ?? null,
  ].filter((id): id is string => id !== null);
}

/** A line as the server answers it now: a deleted account's lines keep no sender. */
function asServed(line: Line): Line {
  const gone = (id: string | undefined) =>
    id !== undefined && deleted.has(id);
  return {
    ...line,
    personId:
      line.personId !== null && deleted.has(line.personId)
        ? null
        : line.personId,
    ...(gone(line.askedBy) ? { askedBy: undefined } : {}),
  };
}

function listed(url: URL): Response {
  let newestFirst = [...lines].reverse().map(asServed);
  const after = url.searchParams.get("after");
  if (after !== null) {
    const index = newestFirst.findIndex((each) => each.id === after);
    newestFirst = newestFirst.slice(0, index);
  }
  const page = newestFirst.slice(0, Number(url.searchParams.get("limit")));
  const former = [
    ...new Set(
      page
        .flatMap(namedBy)
        .filter((id) => !inIt.has(id) && !deleted.has(id)),
    ),
  ].map((id) => PEOPLE[id]);
  return Response.json({
    messages: page,
    nextCursor: null,
    ...(former.length > 0 ? { formerMembers: former } : {}),
  });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL, "/members"))
      return Response.json({
        members: [
          { kind: "bot", id: BOT, name: "Helper" },
          ...[...inIt].map((id) => ({
            ...PEOPLE[id],
            creator: id === ME,
          })),
        ],
        nextCursor: null,
      });
    if (url.pathname === conversationPath(CHANNEL, "/messages"))
      return listed(url);
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

beforeEach(() => {
  queryClient.clear();
  at = 0;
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

const read = () =>
  queryClient.fetchQuery({ ...groupQueryOptions(CHANNEL), staleTime: 0 });

/** Each person's line headed, and each Bot's reply's "asked by", as the transcript says them. */
function labels(group: GroupConversation): string[] {
  const who = { me: ME, people: namedPeople(group) };
  return group.messages
    .filter((line) => !line.event)
    .map((line) =>
      line.agentId === null
        ? `${line.text}: ${senderSaid(line.ownerUserId, who)}`
        : `${line.text}: asked by ${personSaid(line.askedBy, who)}`,
    );
}

/** The departure, as the server makes it. */
const departures = {
  "left the conversation": () => {
    inIt.delete(GONE);
    lines.push(
      said("system", null, "Ines left", {
        event: { action: "left", actorId: GONE },
      }),
    );
  },
  "was taken out": () => {
    inIt.delete(GONE);
    lines.push(
      said("system", null, "Me took Ines out", {
        event: { action: "removed", actorId: ME, personId: GONE },
      }),
    );
  },
  "deleted their account": () => {
    inIt.delete(GONE);
    deleted.add(GONE);
  },
};

/** How the open screen hears of it. */
const heard = {
  // The conversation's frame saying who is in it changed (use-channel-events.ts).
  "a members-changed frame": () => membersChanged(queryClient, CHANNEL),
  // The socket came back without resuming: what it keeps current is read again (lib/live/resync.ts).
  "a reconnect that wasn't resumed": () =>
    resync(queryClient, liveNow(), { missed: true }),
};

for (const [kind, depart] of Object.entries(departures))
  for (const [how, hear] of Object.entries(heard))
    test(`somebody who ${kind} is named alike live (${how}) and after a reload`, async () => {
      await read();
      depart();
      await hear();
      await read();
      const live = labels(
        queryClient.getQueryData<GroupConversation>(
          groupKeys.detail(CHANNEL),
        ) as GroupConversation,
      );

      queryClient.clear();
      const reloaded = labels(await read());

      expect(live).toEqual(reloaded);
      // A deleted account is "Deleted user" both ways; anyone else keeps their name.
      const gone =
        kind === "deleted their account" ? "Deleted user" : "Ines";
      expect(reloaded).toEqual([
        `Before: ${gone}`,
        `An answer: asked by ${gone}`,
        "Thanks: You",
        `During: ${gone}`,
        `Another answer: asked by ${gone}`,
      ]);
    });
