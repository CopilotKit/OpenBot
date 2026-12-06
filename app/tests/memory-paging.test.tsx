import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryList } from "@/components/memory/memories";
import { queryClient as appClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import {
  MEMORY,
  memoryBody,
  memoryContract,
  noContent,
  page,
  problem,
  requestOf,
  served,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Memory, a page at a time. FOUND IN THE PAGINATION AUDIT: the page read every memory before it drew
 * one, and the server stopped at 700 without saying so. Now the first page draws as soon as it is
 * read, the next is read as the end of the list comes into view, the search asks the server so it
 * finds a memory that isn't read yet, and a long list draws only the rows near the screen.
 *
 * The server here answers as the API does (every answer is checked against the spec's schema):
 * newest first, `limit` at a time, a cursor to the next page, `search` matched without regard to
 * case, and a page that may come back short with more after it.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** An IntersectionObserver a test can say came into view. */
class ScrollObserver implements IntersectionObserver {
  static active = new Set<ScrollObserver>();
  readonly root;
  readonly rootMargin;
  readonly thresholds = [0];
  private targets = new Set<Element>();
  constructor(
    private callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    ScrollObserver.active.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    ScrollObserver.active.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  intersect() {
    this.callback(
      [...this.targets].map((target) => ({
        target,
        isIntersecting: true,
        intersectionRatio: 1,
        boundingClientRect: target.getBoundingClientRect(),
        intersectionRect: target.getBoundingClientRect(),
        rootBounds: null,
        time: 0,
      })),
      this,
    );
  }
}

const originalFetch = global.fetch;
const originalObserver = globalThis.IntersectionObserver;
afterEach(() => {
  global.fetch = originalFetch;
  globalThis.IntersectionObserver = originalObserver;
  ScrollObserver.active.clear();
});

/** 330 memories, newest first: "Fact 0." is the newest, "Fact 329." the oldest. */
type Listed = ReturnType<typeof memoryBody> & { id: string };
const ALL: Listed[] = Array.from({ length: 330 }, (_, index) => ({
  ...memoryBody({ content: `Fact ${index}.` }),
  id: `m${index}`,
}));

type Read = {
  limit: string | null;
  cursor: string | null;
  search: string | null;
};

/**
 * The memory list as the server pages it. `empty` makes the first page of a search come back with
 * nothing and a cursor, as a server that stopped looking for the time being does.
 */
function serving(
  memories = ALL,
  options: { emptyFirstSearchPage?: boolean } = {},
) {
  const reads: Read[] = [];
  const deleted: string[] = [];
  let live = [...memories];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = requestOf(input, init);
    const bots = answerBotsList(input, init, { visible: [] });
    if (bots) return bots;
    if (request.path === MEMORY.sources)
      return page(memoryContract.ListMemorySourcesResponse, "sources", []);
    if (
      request.method === "DELETE" &&
      request.path.startsWith(MEMORY.memories)
    ) {
      const id = decodeURIComponent(request.path.split("/").at(-1) ?? "");
      deleted.push(id);
      live = live.filter((memory) => memory.id !== id);
      return noContent();
    }
    if (request.path !== MEMORY.memories)
      return problem(404, "Not found.", "NOT_FOUND");
    const read: Read = {
      limit: request.query.get("limit"),
      cursor: request.query.get("cursor"),
      search: request.query.get("search"),
    };
    reads.push(read);
    const limit = Number(read.limit ?? 50);
    const typed = read.search?.trim().toLowerCase() ?? "";
    const matching = typed
      ? live.filter((memory) => memory.content.toLowerCase().includes(typed))
      : live;
    if (typed && options.emptyFirstSearchPage && !read.cursor)
      return served(memoryContract.ListMemoriesResponse, {
        memories: [],
        nextCursor: "looked0",
      });
    const start =
      read.cursor && read.cursor !== "looked0"
        ? Number(read.cursor.replace("after", "")) + 1
        : 0;
    const shown = matching.slice(start, start + limit);
    const last = start + shown.length - 1;
    return served(memoryContract.ListMemoriesResponse, {
      memories: shown,
      nextCursor: last + 1 < matching.length ? `after${last}` : null,
    });
  }) as unknown as typeof fetch;
  return { reads, deleted };
}

/*
 * The app's own client: a row's writes go through it (`@/query-client`), as they do in the app, so
 * what a forget does to the list is seen here as the person sees it.
 */
afterEach(() => appClient.clear());
function draw(node: ReactNode) {
  appClient.setDefaultOptions({ queries: { retry: false } });
  return render(
    <QueryClientProvider client={appClient}>{node}</QueryClientProvider>,
  );
}

const rows = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll("[data-slot=item]").length;

test("the first page draws on its own, and the next is read as the end comes into view", async () => {
  globalThis.IntersectionObserver = ScrollObserver;
  const { reads } = serving();
  const view = draw(<MemoryList />);
  expect(await view.findByText("Fact 0.")).toBeTruthy();
  // One page, not the whole list: 50 drawn, the 51st not read yet.
  expect(reads).toEqual([{ limit: "50", cursor: null, search: null }]);
  expect(rows(view)).toBe(50);
  expect(view.queryByText("Fact 50.")).toBeNull();
  // The end of the list comes into view.
  await waitFor(() => expect(ScrollObserver.active.size).toBeGreaterThan(0));
  act(() => {
    for (const observer of ScrollObserver.active) observer.intersect();
  });
  expect(await view.findByText("Fact 99.")).toBeTruthy();
  expect(reads[1]).toEqual({ limit: "50", cursor: "after49", search: null });
  expect(rows(view)).toBe(100);
});

test("Show more reads the next page where nothing watches the scroll", async () => {
  // No IntersectionObserver: the button is the way on.
  globalThis.IntersectionObserver =
    undefined as unknown as typeof IntersectionObserver;
  const { reads } = serving();
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 0.");
  await user.click(view.getByRole("button", { name: "Show more" }));
  expect(await view.findByText("Fact 50.")).toBeTruthy();
  expect(reads.map((read) => read.cursor)).toEqual([null, "after49"]);
});

test("the search asks the server, and finds a memory not on the first page", async () => {
  const { reads } = serving();
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 0.");
  await user.type(
    view.getByRole("searchbox", { name: "Search memories" }),
    "FACT 300",
  );
  expect(await view.findByText("Fact 300.")).toBeTruthy();
  await waitFor(() => expect(view.queryByText("Fact 0.")).toBeNull());
  expect(rows(view)).toBe(1);
  // Debounced: one request for what was typed, not one per key, and never the whole list.
  expect(reads.filter((read) => read.search !== null)).toEqual([
    { limit: "50", cursor: null, search: "FACT 300" },
  ]);
});

test("a search with nothing to find says so, and clearing it lists them all again", async () => {
  serving();
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 0.");
  const box = view.getByRole("searchbox", { name: "Search memories" });
  await user.type(box, "pelican");
  expect(await view.findByText("No matches")).toBeTruthy();
  expect(
    view.getByText(
      'No memory matches "pelican". Clear the search to see them all.',
    ),
  ).toBeTruthy();
  await user.type(box, "{Backspace}".repeat("pelican".length));
  expect(await view.findByText("Fact 0.")).toBeTruthy();
});

test("a page that comes back empty with more after it is read on by itself", async () => {
  const { reads } = serving(ALL, { emptyFirstSearchPage: true });
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 0.");
  await user.type(
    view.getByRole("searchbox", { name: "Search memories" }),
    "Fact 329",
  );
  // Not "No matches" for the empty page: the list goes on, and the memory is after it.
  expect(await view.findByText("Fact 329.")).toBeTruthy();
  expect(view.queryByText("No matches")).toBeNull();
  expect(
    reads.filter((read) => read.search !== null).map((read) => read.cursor),
  ).toEqual([null, "looked0"]);
});

test("with no memories it says how they arrive, and offers no search", async () => {
  serving([]);
  const view = draw(<MemoryList />);
  expect(await view.findByText("No memories yet")).toBeTruthy();
  expect(view.queryByRole("searchbox")).toBeNull();
});

test("forgetting a memory takes it off the list at once", async () => {
  const { deleted } = serving(ALL.slice(0, 3));
  let release: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  const served = global.fetch;
  // The server takes its time over the forget: the row is gone before it answers.
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET").toUpperCase() === "DELETE") await answered;
    return served(input, init);
  }) as typeof fetch;
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 1.");
  await user.click(view.getAllByRole("button", { name: "Forget" })[1]!);
  await waitFor(() => expect(view.queryByText("Fact 1.")).toBeNull());
  expect(view.getByText("Fact 0.")).toBeTruthy();
  release();
  await waitFor(() => expect(deleted).toEqual(["m1"]));
  await waitFor(() => expect(rows(view)).toBe(2));
});

test("a long list draws only the rows near the screen", async () => {
  globalThis.IntersectionObserver = ScrollObserver;
  serving();
  const view = draw(
    <div style={{ height: "600px", overflowY: "auto" }}>
      <MemoryList />
    </div>,
  );
  await view.findByText("Fact 0.");
  // 50 drawn whole.
  expect(view.container.querySelector("[data-memory-rows]")).toBeNull();
  await waitFor(() => expect(ScrollObserver.active.size).toBeGreaterThan(0));
  act(() => {
    for (const observer of ScrollObserver.active) observer.intersect();
  });
  // 100 read: from here only the rows near the screen are drawn, inside the box that scrolls.
  await waitFor(() =>
    expect(
      view.container.querySelector("[data-memory-rows=near-screen]"),
    ).toBeTruthy(),
  );
  expect(rows(view)).toBeLessThan(100);
});
