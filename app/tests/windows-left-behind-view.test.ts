import { describe, expect, test } from "bun:test";
import type { LeftBehindWindowsVm } from "@/lib/api/generated/model";
import { ClientError } from "@/lib/client";
import {
  type LeftBehindFailed,
  type LeftBehindWindowsVmPage,
  leftBehindView,
} from "@/lib/windows-computer/machines";

/*
 * What Admin, Computers' VMs left behind shows, from the pages read, the last read that failed and settled, and
 * what is on its way: hidden, or the rows with at most one message and which controls. One rule, so no two
 * messages or two buttons for one thing can be drawn at once.
 */

const vm = (name: string): LeftBehindWindowsVm => ({
  vm: name,
  since: "2026-11-20T09:00:00.000Z",
  lastTriedAt: "2026-12-01T09:00:00.000Z",
  error: "AuthorizationFailed",
});

const page = (
  names: string[],
  nextCursor: string | null,
  looped = false,
): LeftBehindWindowsVmPage => ({
  vms: names.map(vm),
  nextCursor,
  used: [],
  looped,
});

const broke = new ClientError("Couldn't load the VMs left behind.", 500);
/** A 503 that says when to ask again: OpenBot holding off for now, not a failure (lib/load-failure.tsx). */
const held = new ClientError(
  "Couldn't load the VMs left behind.",
  503,
  "UNAVAILABLE",
  { detail: "OpenBot is moving this organization. Try again in a moment." },
  30_000,
);
const failed = (read: LeftBehindFailed["read"], error: unknown = broke) => ({
  read,
  error,
});

type Input = Parameters<typeof leftBehindView>[0];
const idle: Omit<Input, "pages"> = {
  failed: null,
  fetching: false,
  fetchingMore: false,
  hasNextPage: false,
};

/** The view, cut down to what each case checks: hidden, or rows, intro, the message and its Try again, Show more. */
function seen(input: Partial<Input>) {
  const view = leftBehindView({ ...idle, pages: undefined, ...input });
  if (!view.shown) return "hidden";
  return {
    rows: view.vms.map((one) => one.vm),
    intro: view.intro,
    message: view.message && {
      said: view.message.said,
      held: view.message.held,
      tryAgain: view.message.tryAgain,
    },
    showMore: view.showMore,
  };
}

const more = { disabled: false, loading: false };

describe("what the VMs left behind section shows", () => {
  const cases: { name: string; input: Partial<Input>; shows: unknown }[] = [
    {
      name: "the first page on its way: hidden",
      input: { fetching: true },
      shows: "hidden",
    },
    {
      name: "a first page empty and the last (or the not-managed 404): hidden",
      input: { pages: [page([], null)] },
      shows: "hidden",
    },
    {
      name: "a read again that failed while nothing is listed: hidden",
      input: { pages: [page([], null)], failed: failed("again") },
      shows: "hidden",
    },
    {
      name: "rows, and more to come: Show more",
      input: { pages: [page(["a"], "B")], hasNextPage: true },
      shows: { rows: ["a"], intro: true, message: null, showMore: more },
    },
    {
      name: "an empty first page with a cursor: Show more, no rows yet",
      input: { pages: [page([], "B")], hasNextPage: true },
      shows: { rows: [], intro: true, message: null, showMore: more },
    },
    {
      name: "a first read that failed: its failure with Try again, nothing else",
      input: { failed: failed("first") },
      shows: {
        rows: [],
        intro: false,
        message: { said: "first", held: false, tryAgain: true },
        showMore: null,
      },
    },
    {
      name: "a first read that failed, tried again: still said while that is on its way, Try again held by `fetching`",
      input: { failed: failed("first"), fetching: true },
      shows: {
        rows: [],
        intro: false,
        message: { said: "first", held: false, tryAgain: true },
        showMore: null,
      },
    },
    {
      name: "a Show more that failed: said under the rows, Show more is the way to try again",
      input: {
        pages: [page(["a"], "B")],
        hasNextPage: true,
        failed: failed("more"),
      },
      shows: {
        rows: ["a"],
        intro: true,
        message: { said: "more", held: false, tryAgain: false },
        showMore: more,
      },
    },
    {
      name: "a Show more that failed, with a read again on its way: still the Show more failure, Show more held",
      input: {
        pages: [page(["a"], "B")],
        hasNextPage: true,
        failed: failed("more"),
        fetching: true,
      },
      shows: {
        rows: ["a"],
        intro: true,
        message: { said: "more", held: false, tryAgain: false },
        showMore: { disabled: true, loading: false },
      },
    },
    {
      name: "a read again that failed with rows shown: may be out of date, Try again, Show more held until a read again works",
      input: {
        pages: [page(["a"], "B")],
        hasNextPage: true,
        failed: failed("again"),
      },
      shows: {
        rows: ["a"],
        intro: true,
        message: { said: "again", held: false, tryAgain: true },
        showMore: { disabled: true, loading: false },
      },
    },
    {
      name: "a Show more merely loading: no message, Show more says it is loading",
      input: {
        pages: [page(["a"], "B")],
        hasNextPage: true,
        fetching: true,
        fetchingMore: true,
      },
      shows: {
        rows: ["a"],
        intro: true,
        message: null,
        showMore: { disabled: true, loading: true },
      },
    },
    {
      name: "a list the server sent in a loop: said, with no Try again and no Show more",
      input: { pages: [page(["a"], "B"), page(["b"], null, true)] },
      shows: {
        rows: ["a", "b"],
        intro: true,
        message: { said: "looped", held: false, tryAgain: false },
        showMore: null,
      },
    },
    {
      name: "the loop wins over a read again that failed after it",
      input: {
        pages: [page(["a"], "B"), page(["b"], null, true)],
        failed: failed("again"),
      },
      shows: {
        rows: ["a", "b"],
        intro: true,
        message: { said: "looped", held: false, tryAgain: false },
        showMore: null,
      },
    },
    {
      name: "a loop with nothing listed: said, with no intro over no rows",
      input: { pages: [page([], null, true)] },
      shows: {
        rows: [],
        intro: false,
        message: { said: "looped", held: false, tryAgain: false },
        showMore: null,
      },
    },
    {
      name: "OpenBot holding off on the first read: said calmly, no Try again (it is asked again by itself)",
      input: { failed: failed("first", held) },
      shows: {
        rows: [],
        intro: false,
        message: { said: "first", held: true, tryAgain: false },
        showMore: null,
      },
    },
    {
      name: "OpenBot holding off on a read again: said calmly, no Try again, Show more still held",
      input: {
        pages: [page(["a"], "B")],
        hasNextPage: true,
        failed: failed("again", held),
      },
      shows: {
        rows: ["a"],
        intro: true,
        message: { said: "again", held: true, tryAgain: false },
        showMore: { disabled: true, loading: false },
      },
    },
  ];

  for (const one of cases) {
    test(one.name, () => {
      expect(seen(one.input)).toEqual(one.shows as never);
    });
  }
});
