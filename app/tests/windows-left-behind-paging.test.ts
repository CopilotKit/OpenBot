import { describe, expect, test } from "bun:test";
import type { LeftBehindWindowsVm } from "@/lib/api/generated/model";
import { ClientError } from "@/lib/client";
import {
  type LeftBehindPageParam,
  type LeftBehindWindowsVmPage,
  leftBehindPage,
  leftBehindShown,
  leftBehindWindowsVmPagesQueryOptions,
} from "@/lib/windows-computer/machines";

/*
 * The paging rule of Admin, Computers' VMs left behind, against the answers a server can give: an empty page with a
 * cursor, a cursor handed back again (on its own page, or two pages on), the same VM on two pages, the end of the
 * list, and failures. Each case is one read of the whole list, Show more pressed until it ends.
 */

const vm = (name: string): LeftBehindWindowsVm => ({
  vm: name,
  since: "2026-11-20T09:00:00.000Z",
  lastTriedAt: "2026-12-01T09:00:00.000Z",
  error: "AuthorizationFailed",
});

type Answer =
  | { items: LeftBehindWindowsVm[]; nextCursor: string | null }
  | { error: unknown };

const page = (names: string[], nextCursor: string | null): Answer => ({
  items: names.map(vm),
  nextCursor,
});

const notFound = () => new ClientError("Not found.", 404, "NOT_FOUND");

/**
 * Reads the list as the section does, from the first page, through Show more until it ends, loops or fails, with the
 * section's own query options: their first page's param and their next-page rule. `answers` is what the server says
 * to each cursor (`""` for the first page). Says the requests made, the rows of each page shown, the pages, and how it
 * ended.
 */
const { initialPageParam, getNextPageParam } =
  leftBehindWindowsVmPagesQueryOptions(true);

function readAll(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const shown: string[][] = [];
  const pages: LeftBehindWindowsVmPage[] = [];
  let param: LeftBehindPageParam | undefined | null = initialPageParam;
  while (param) {
    asked.push(param.cursor);
    if (asked.length > 100) throw new Error("never ended");
    let next: LeftBehindWindowsVmPage;
    try {
      next = leftBehindPage(
        param,
        answers[param.cursor] ?? {
          error: new Error(`no answer for ${param.cursor}`),
        },
      );
    } catch (error) {
      return { asked, shown, pages, failed: error };
    }
    pages.push(next);
    shown.push(next.vms.map((one) => one.vm));
    param = getNextPageParam(next, pages, param, []);
  }
  return {
    asked,
    shown,
    pages,
    failed: pages.some((one) => one.looped) ? "looped" : undefined,
  };
}

describe("the VMs left behind, read page by page", () => {
  const cases: {
    name: string;
    answers: Record<string, Answer>;
    asked: string[];
    shown: string[][];
    failed: "looped" | "other" | "none";
  }[] = [
    {
      name: "one page, the end of the list",
      answers: { "": page(["a"], null) },
      asked: [""],
      shown: [["a"]],
      failed: "none",
    },
    {
      name: "an empty page with a cursor is shown as it is, and Show more goes on",
      answers: { "": page([], "B"), B: page([], "C"), C: page(["c"], null) },
      asked: ["", "B", "C"],
      shown: [[], [], ["c"]],
      failed: "none",
    },
    {
      name: "a page that hands back its own cursor is shown, and ends the list as a loop",
      answers: { "": page(["one"], "A"), A: page(["two"], "A") },
      asked: ["", "A"],
      shown: [["one"], ["two"]],
      failed: "looped",
    },
    {
      name: "a page that hands back the first page's cursor ends the list as a loop",
      answers: { "": page(["one"], "") },
      asked: [""],
      shown: [["one"]],
      failed: "looped",
    },
    {
      name: "pages that go A, B, A end as a loop on the way back",
      answers: {
        "": page(["one"], "A"),
        A: page([], "B"),
        B: page(["three"], "A"),
      },
      asked: ["", "A", "B"],
      shown: [["one"], [], ["three"]],
      failed: "looped",
    },
    {
      name: "a VM named on two pages is listed on the first only",
      answers: { "": page(["a", "b"], "B"), B: page(["b", "c"], null) },
      asked: ["", "B"],
      shown: [["a", "b"], ["c"]],
      failed: "none",
    },
    {
      name: "the same VM twice on one page is listed once",
      answers: { "": page(["a", "a"], null) },
      asked: [""],
      shown: [["a"]],
      failed: "none",
    },
    {
      name: "a 404 on the first page is nothing to show",
      answers: { "": { error: notFound() } },
      asked: [""],
      shown: [[]],
      failed: "none",
    },
    {
      name: "a 404 on Show more fails, keeping the page shown",
      answers: { "": page(["a"], "B"), B: { error: notFound() } },
      asked: ["", "B"],
      shown: [["a"]],
      failed: "other",
    },
  ];

  for (const one of cases) {
    test(one.name, () => {
      const result = readAll(one.answers);
      expect(result.asked).toEqual(one.asked);
      expect(result.shown).toEqual(one.shown);
      const failed =
        result.failed === undefined
          ? "none"
          : result.failed === "looped"
            ? "looped"
            : "other";
      expect(failed).toBe(one.failed);
    });
  }

  test("hidden only where the first page is empty and the last", () => {
    const shown = (answers: Record<string, Answer>) =>
      leftBehindShown(readAll(answers).pages);
    expect(shown({ "": page([], null) })).toBe(false);
    expect(shown({ "": { error: notFound() } })).toBe(false);
    expect(shown({ "": page(["a"], null) })).toBe(true);
    // An empty first page with a cursor shows the section, with Show more and no rows yet.
    expect(shown({ "": page([], "B"), B: page([], null) })).toBe(true);
  });
});
