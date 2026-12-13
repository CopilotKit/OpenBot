import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import {
  computerFleetPagesQueryOptions,
  computerStatusQueryOptions,
} from "../src/lib/computers/queries";

/**
 * The organization's computers and one Bot's computer's state, read from the API.
 *
 * The API pages the list, and the Computers screen reads it a page at a time, with Show more while
 * the server says there is another page: reading every page before showing any made an organization
 * with thousands of computers wait for all of them. The fake answers only the API's addresses, so a
 * read sent anywhere else is not found and fails here.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LIST = "/api/v2/organizations/default/computers";
const one = (id: string) => ({
  id,
  computer: id,
  kind: "person" as const,
  personId: id.slice("person:".length),
  running: true,
  startedAt: null,
});

function serveTwoPages(asked: string[]) {
  globalThis.fetch = (async (url: Parameters<typeof fetch>[0]) => {
    const address = new URL(String(url), "http://openbot.test");
    asked.push(`${address.pathname}${address.search}`);
    if (address.pathname !== LIST)
      return Response.json({ error: "Not found." }, { status: 404 });
    return address.searchParams.get("cursor") === "bmV4dA"
      ? Response.json({
          computers: [one("person:c")],
          isolation: "per-person",
          nextCursor: null,
        })
      : Response.json({
          computers: [one("person:a"), one("person:b")],
          isolation: "per-person",
          nextCursor: "bmV4dA",
        });
  }) as unknown as typeof fetch;
}

test("the list is read a page at a time: the first page alone, and the next with its cursor", async () => {
  const asked: string[] = [];
  serveTwoPages(asked);
  const client = new QueryClient();

  const first = await client.fetchInfiniteQuery(
    computerFleetPagesQueryOptions(),
  );
  expect(first.pages.map((page) => page.computers.length)).toEqual([2]);
  expect(first.pages[0]?.isolation).toBe("per-person");
  expect(asked).toEqual([LIST]);

  const both = await client.fetchInfiniteQuery({
    ...computerFleetPagesQueryOptions(),
    pages: 2,
  });
  expect(
    both.pages.flatMap((page) =>
      page.computers.map((computer) => computer.computer),
    ),
  ).toEqual(["person:a", "person:b", "person:c"]);
  expect(asked.at(-1)).toBe(`${LIST}?cursor=bmV4dA`);
});

test("a search, and one Bot's computers, are asked of the server", async () => {
  const asked: string[] = [];
  serveTwoPages(asked);
  const client = new QueryClient();

  await client.fetchInfiniteQuery(
    computerFleetPagesQueryOptions({ search: "zelda" }),
  );
  await client.fetchInfiniteQuery(
    computerFleetPagesQueryOptions({ botId: "bot-1" }),
  );
  expect(asked).toEqual([`${LIST}?search=zelda`, `${LIST}?botId=bot-1`]);
});

test("a Bot's computer's state is read at the computer's own address", async () => {
  globalThis.fetch = (async (url: Parameters<typeof fetch>[0]) =>
    String(url) === `${LIST}/bot-1`
      ? Response.json({ botId: "bot-1", state: "absent" })
      : Response.json(
          { error: "Not found." },
          { status: 404 },
        )) as unknown as typeof fetch;

  expect(
    await new QueryClient().fetchQuery(computerStatusQueryOptions("bot-1")),
  ).toEqual({ botId: "bot-1", state: "absent" });
});
