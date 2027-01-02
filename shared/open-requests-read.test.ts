import { expect, test } from "bun:test";
import {
  type OpenRequests,
  readOpenRequests,
  withKnown,
} from "./open-requests-read";

/**
 * THE ONE READ OF WHAT WAITS ON THE PERSON (R49), against a listRequests that pages as the server
 * does (a cursor to the next page, newest first) and fails a page when told to: a later page that
 * fails keeps what was read, with what was known, and says the read isn't complete; Retry reads every
 * page again; a first page that fails, or a read called off, fails as before.
 */
type Request = { id: string; version: number; subject: string };

const ask = (id: string, version = 1): Request => ({
  id,
  version,
  subject: `${id} v${version}`,
});

/** A listRequests with `pages`, one array a page; a page whose number is in `failing` fails. */
function server(pages: Request[][], failing: Set<number> = new Set()) {
  const asked: (string | undefined)[] = [];
  return {
    asked,
    readPage: async (cursor: string | undefined) => {
      asked.push(cursor);
      const at = cursor === undefined ? 0 : Number(cursor);
      if (failing.has(at)) throw new Error("OpenBot is busy. Try again.");
      return {
        requests: pages[at] ?? [],
        nextCursor: at + 1 < pages.length ? String(at + 1) : null,
      };
    },
  };
}

const ids = (read: OpenRequests<Request>) =>
  read.requests.map((one) => `${one.id}@${one.version}`);

test("page 1 read, page 2 failed: page 1 is kept with what was known, and the read isn't complete; Retry reads it whole", async () => {
  const known = await readOpenRequests(
    server([[ask("b")], [ask("a")]]).readPage,
  );
  expect(known.complete).toBe(true);
  expect(ids(known)).toEqual(["b@1", "a@1"]);

  // A new request on page 1, and page 2 fails.
  const failing = new Set([1]);
  const now = server([[ask("c"), ask("b")], [ask("a")]], failing);
  const part = await readOpenRequests(now.readPage, known);
  expect(part.complete).toBe(false);
  expect(ids(part)).toEqual(["c@1", "b@1", "a@1"]);

  // Retry, from the first page, and answered whole: the server's list, nothing carried from before.
  failing.clear();
  const after = server([[ask("c")], [ask("b")]]);
  const whole = await readOpenRequests(after.readPage, part);
  expect(after.asked).toEqual([undefined, "1"]);
  expect(whole.complete).toBe(true);
  expect(ids(whole)).toEqual(["c@1", "b@1"]);
});

test("with nothing known, the pages read are still shown", async () => {
  const part = await readOpenRequests(
    server([[ask("b")], [ask("a")]], new Set([1])).readPage,
  );
  expect(part.complete).toBe(false);
  expect(ids(part)).toEqual(["b@1"]);
});

test("a request in both is the freshest version of it", () => {
  const known = [ask("b", 3), ask("a", 1)];
  expect(
    withKnown([ask("b", 2), ask("a", 2)], false, known).map(
      (one) => `${one.id}@${one.version}`,
    ),
  ).toEqual(["b@3", "a@2"]);
  // A complete read is the server's whole list, as it is now.
  expect(withKnown([ask("a", 2)], true, known)).toEqual([ask("a", 2)]);
});

test("a first page that fails, or a read called off, fails: what was known stays where it is", async () => {
  await expect(
    readOpenRequests(server([[ask("b")]], new Set([0])).readPage, {
      requests: [ask("b")],
      complete: true,
    }),
  ).rejects.toThrow("OpenBot is busy");

  const stop = new AbortController();
  const calledOff = server([[ask("b")], [ask("a")]]);
  await expect(
    readOpenRequests(
      async (cursor) => {
        if (cursor !== undefined) {
          stop.abort();
          throw new Error("The read was called off.");
        }
        return calledOff.readPage(cursor);
      },
      undefined,
      stop.signal,
    ),
  ).rejects.toThrow("called off");
});

test("a cursor the server gives twice ends the read, as a whole one", async () => {
  let reads = 0;
  const looped = await readOpenRequests(async (cursor) => {
    reads += 1;
    return { requests: cursor ? [] : [ask("b")], nextCursor: "again" };
  });
  expect(reads).toBe(2);
  expect(looped.complete).toBe(true);
  expect(ids(looped)).toEqual(["b@1"]);
});
