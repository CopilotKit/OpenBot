import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isCancelledError, MutationObserver } from "@tanstack/react-query";
import {
  type GroupConversation,
  groupKeys,
  groupQueryOptions,
  loadOlderGroupLinesMutationOptions,
} from "@/lib/groups";
import { deferred } from "@/lib/older-browsers";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { conversationPath, delayedBody } from "./conversations-api";

/**
 * A LONG GROUP OPENS AT ITS NEWEST LINES, EVERY OLDER LINE IS REACHABLE, AND A STREAMING REPLY IS
 * READ ON ITS OWN.
 *
 * The group read its newest 200 lines and nothing older could be reached; and while a Bot replied it
 * read those 200 again every second and a half. Now it reads the newest page, older pages as the
 * person scrolls back, and every read after the first asks only for what follows the newest line that
 * can no longer change.
 *
 * The server here answers as OpenBot's `listConversationMessages` does: newest first, `limit`, an
 * opaque `cursor` that pages back, and `after`, which answers only the lines ahead of the one named
 * and refuses one the group doesn't hold with 400.
 */

const CHANNEL = "group-long";
const BOT = "errands";

type Line = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string;
};

/** The group's lines, oldest first. */
let lines: Line[] = [];
/** Each read of the lines, as asked. */
let asked: URLSearchParams[] = [];
/** People in the group besides "me", as the server holds them now. */
let others: { kind: "person"; id: string; name: string; email: string }[] = [];
let originalFetch: typeof fetch;

function line(index: number, status = "completed"): Line {
  const bot = index % 2 === 1;
  return {
    id: `line-${String(index).padStart(4, "0")}`,
    role: bot ? "bot" : "person",
    personId: "me",
    botId: bot ? BOT : null,
    text: `Line ${index}`,
    status,
    createdAt: new Date(Date.UTC(2026, 10, 1) + index * 1000).toISOString(),
  };
}

function listed(url: URL): Response {
  asked.push(url.searchParams);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  let newestFirst = [...lines].reverse();
  const after = url.searchParams.get("after");
  if (after !== null) {
    const at = newestFirst.findIndex((each) => each.id === after);
    if (at === -1)
      return Response.json(
        {
          type: "about:blank",
          status: 400,
          detail: "That message isn't in this conversation.",
        },
        {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        },
      );
    newestFirst = newestFirst.slice(0, at);
  }
  const cursor = url.searchParams.get("cursor");
  const from = cursor === null ? 0 : Number(atob(cursor));
  const page = newestFirst.slice(from, from + limit);
  const next =
    from + limit < newestFirst.length ? btoa(String(from + limit)) : null;
  return Response.json({ messages: page, nextCursor: next });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL, "/members"))
      return Response.json({
        members: [
          { kind: "bot", id: BOT, name: "Errand Helper" },
          {
            kind: "person",
            id: "me",
            name: "Me",
            email: "me@example.test",
            creator: true,
          },
          ...others,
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
  asked = [];
  others = [];
  lines = Array.from({ length: 450 }, (_, index) => line(index));
});

const read = () =>
  queryClient.fetchQuery({ ...groupQueryOptions(CHANNEL), staleTime: 0 });
const held = () =>
  queryClient.getQueryData<GroupConversation>(groupKeys.detail(CHANNEL));

test.each([
  "opening",
  "a new author",
  "a reply ending",
  "an interrupted update",
])(
  "leaving the organization stops the group's member and transcript pages (%s)",
  async (reason) => {
    const delta = reason === "an interrupted update";
    if (reason !== "opening") {
      const createdAt = new Date().toISOString();
      lines[449] = { ...line(449, "running"), createdAt };
      await read();
      if (reason === "a new author")
        lines.push({ ...line(450), personId: "member-0", createdAt });
      else if (!delta) lines[449] = { ...line(449), createdAt };
    }
    const started = deferred<AbortSignal | null | undefined>();
    const release = deferred<void>();
    const pages: (string | null)[] = [];
    const members = Array.from({ length: 100 }, (_, i) => ({
      kind: "person",
      id: `member-${i}`,
      name: `Member ${i}`,
      email: `member-${i}@example.test`,
    }));
    const serve = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (delta && url.searchParams.has("after")) {
        started.resolve(init?.signal);
        await release.promise;
        init?.signal?.throwIfAborted();
      }
      if (url.pathname === conversationPath(CHANNEL, "/members")) {
        pages.push(url.searchParams.get("cursor"));
        if (!delta && pages.length === 1) {
          started.resolve(init?.signal);
          // An answer already on its way still has another page. Nobody should ask for it.
          await release.promise;
          return Response.json({ members, nextCursor: "old-members" });
        }
        if (!url.searchParams.has("cursor"))
          return Response.json({ members, nextCursor: "fresh-members" });
      }
      return serve(input, init);
    }) as typeof fetch;
    try {
      const previous = held();
      const left = read().catch((error) => {
        if (!isCancelledError(error)) throw error;
      });
      const signal = await started.promise;
      asked = [];
      setCurrentOrganization("another");
      setCurrentOrganization("default");
      release.resolve();
      // A cancelled refresh answers the previously held transcript. An initial read has none.
      expect(await left).toBe(previous);
      // A fresh visit still reads its members and transcript normally.
      const fresh = await read();
      expect(fresh.people).toHaveLength(101);
      expect(fresh.people.at(-1)?.userId).toBe("me");
      expect(pages).toEqual(
        delta ? [null, "fresh-members"] : [null, null, "fresh-members"],
      );
      expect(asked).toHaveLength(1);
      expect(signal?.aborted).toBeTrue();
    } finally {
      release.resolve();
      globalThis.fetch = serve;
      setCurrentOrganization("default");
    }
  },
);

test("returning to the same group and cursor ignores an older page already arriving", async () => {
  const first = await read();
  const pending = delayedBody();
  const serve = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (!url.searchParams.has("cursor")) return serve(input, init);
    return pending.hold(listed(url), init?.signal);
  }) as typeof fetch;
  const older = () =>
    new MutationObserver(
      queryClient,
      loadOlderGroupLinesMutationOptions(queryClient, CHANNEL),
    ).mutate();
  try {
    const left = older().catch((error) => {
      if (!isCancelledError(error)) throw error;
    });
    const signal = await pending.reading;
    setCurrentOrganization("another");
    setCurrentOrganization("default");
    lines[349] = { ...line(349), text: "The updated line" };
    const fresh = await read();
    expect(fresh.olderCursor).toBe(first.olderCursor);
    pending.finish();
    await left;
    expect(held()?.messages[0]?.id).toBe("line-0350");
    expect(held()?.olderCursor).toBe(first.olderCursor);
    expect(signal?.aborted).toBeTrue();
  } finally {
    pending.finish();
    globalThis.fetch = serve;
    setCurrentOrganization("default");
  }
  await older();
  expect(held()?.messages).toHaveLength(200);
  expect(held()?.messages[99]?.text).toBe("The updated line");
});

test("it opens at the newest 100 lines, and every older line is reached a page at a time", async () => {
  const first = await read();
  expect(first.messages.map((each) => each.id)).toEqual(
    lines.slice(350).map((each) => each.id),
  );
  expect(first.olderCursor).not.toBeNull();
  expect(asked[0]?.get("limit")).toBe("100");

  const older = loadOlderGroupLinesMutationOptions(queryClient, CHANNEL);
  while (held()?.olderCursor) await older.mutationFn?.(undefined, {} as never);

  // All 450, oldest first, none twice: more than the 200 the group used to stop at.
  expect(held()?.messages.map((each) => each.id)).toEqual(
    lines.map((each) => each.id),
  );
  expect(held()?.olderCursor).toBeNull();
});

test("while a Bot replies, each read asks only for what follows the newest line that can't change", async () => {
  lines[449] = line(449, "running");
  await read();
  const older = loadOlderGroupLinesMutationOptions(queryClient, CHANNEL);
  await older.mutationFn?.(undefined, {} as never);
  expect(held()?.messages).toHaveLength(200);
  asked = [];

  // The reply grows, and a person's line lands after it.
  lines[449] = { ...line(449, "running"), text: "Line 449, half way" };
  lines.push(line(450));
  await read();

  // Asked after the line before the running reply, not the newest page again.
  expect(asked).toHaveLength(1);
  expect(asked[0]?.get("after")).toBe("line-0448");
  const now = held();
  expect(now?.messages).toHaveLength(201);
  expect(now?.messages.at(-2)?.text).toBe("Line 449, half way");
  expect(now?.messages.at(-1)?.id).toBe("line-0450");
  // The older page read before is still held.
  expect(now?.messages[0]?.id).toBe("line-0250");
});

/*
 * FOUND IN THE SETTINGS MCP V4 END-TO-END RUN. Asked in the group, a Bot took somebody out of it; its
 * reply ended, reads stopped, and the header still counted them until the page was opened again: the
 * reads made while a reply streams skip the members, and the last of them is the one that sees it end.
 */
test("the read that sees a Bot's reply end reads who is in the group, which its turn may have changed", async () => {
  others = [
    { kind: "person", id: "marcus", name: "Marcus", email: "m@example.test" },
  ];
  const now = new Date().toISOString();
  lines[449] = { ...line(449, "running"), createdAt: now };
  await read();
  expect(held()?.people.map((person) => person.userId)).toEqual([
    "me",
    "marcus",
  ]);
  // While it streams, a read skips the members.
  await read();
  expect(asked.length).toBeGreaterThan(1);

  // The Bot takes Marcus out, and its reply ends.
  others = [];
  lines[449] = { ...line(449), createdAt: now };
  await read();

  expect(held()?.people.map((person) => person.userId)).toEqual(["me"]);
});

test("more new lines than one page holds reads the newest page again, so nothing between is left out", async () => {
  await read();
  for (let index = 450; index < 700; index += 1) lines.push(line(index));
  asked = [];

  const now = await read();

  expect(asked.map((params) => params.get("after"))).toEqual([
    "line-0449",
    null,
  ]);
  expect(now.messages.map((each) => each.id)).toEqual(
    lines.slice(600).map((each) => each.id),
  );
  expect(now.olderCursor).not.toBeNull();
});
