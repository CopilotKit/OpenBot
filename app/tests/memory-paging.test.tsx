import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryList, RememberFact } from "@/components/memory/memories";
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
  readonly scrollMargin;
  readonly thresholds = [0];
  private targets = new Set<Element>();
  constructor(
    private callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    this.scrollMargin = options.scrollMargin ?? "0px";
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

/** A door a request waits at until the test opens it. */
function door() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/**
 * The memory list as the server pages it. `empty` makes the first page of a search come back with
 * nothing and a cursor, as a server that stopped looking for the time being does.
 *
 * `hold.writes` keeps a forget, a change or a new fact waiting until it is opened; `hold.reads` does
 * the same to every read of the list after it is set, so a test sees what a write drew before the
 * list is read again. `refuse` answers the next change with the server's refusal.
 */
function serving(
  memories = ALL,
  options: { emptyFirstSearchPage?: boolean } = {},
) {
  const reads: Read[] = [];
  const deleted: string[] = [];
  const hold: {
    writes: ReturnType<typeof door> | null;
    reads: ReturnType<typeof door> | null;
    refuse: string | null;
  } = { writes: null, reads: null, refuse: null };
  let live = [...memories];
  let made = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = requestOf(input, init);
    const bots = answerBotsList(input, init, { visible: [] });
    if (bots) return bots;
    if (request.path === MEMORY.sources)
      return page(memoryContract.ListMemorySourcesResponse, "sources", []);
    if (request.method !== "GET" && hold.writes) await hold.writes.opened;
    if (
      request.method === "DELETE" &&
      request.path.startsWith(MEMORY.memories)
    ) {
      const id = decodeURIComponent(request.path.split("/").at(-1) ?? "");
      deleted.push(id);
      live = live.filter((memory) => memory.id !== id);
      return noContent();
    }
    if (
      request.method === "PATCH" &&
      request.path.startsWith(`${MEMORY.memories}/`)
    ) {
      if (hold.refuse) {
        const sentence = hold.refuse;
        hold.refuse = null;
        return problem(409, sentence, "CONFLICT");
      }
      const id = decodeURIComponent(request.path.split("/").at(-1) ?? "");
      const changed = { ...live.find((memory) => memory.id === id)! };
      Object.assign(changed, request.body);
      if (request.body?.content !== undefined) changed.reviewState = "edited";
      live = live.map((memory) => (memory.id === id ? changed : memory));
      return served(memoryContract.UpdateMemoryResponse, changed);
    }
    if (request.method === "POST" && request.path === MEMORY.memories) {
      const added = {
        ...memoryBody({ content: String(request.body?.content) }),
        id: `new${made++}`,
      };
      // Newest first.
      live = [added, ...live];
      return served(memoryContract.CreateMemoryResponse, added);
    }
    if (request.path !== MEMORY.memories)
      return problem(404, "Not found.", "NOT_FOUND");
    if (hold.reads) await hold.reads.opened;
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
  return { reads, deleted, hold };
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

/*
 * The writes on a row reach the list the page draws, a page at a time. FOUND MERGING THE MEMORY PAGES
 * WITH "EVERY PRESS ANSWERS AT ONCE": the writes put the press and the server's answer in the whole
 * list (`["memory"]`), which the page no longer reads, so a switch didn't move when pressed and a
 * forget, an edit or a new fact showed only once every page had been read again.
 */

test("a forgotten memory stays while the server forgets it, and leaves on its answer", async () => {
  const { deleted, hold } = serving(ALL.slice(0, 3));
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 1.");
  hold.writes = door();
  await user.click(view.getAllByRole("button", { name: "Forget" })[1]!);
  // Until the server has forgotten it, Bots still use it, so its row stays.
  await settleReactWork();
  expect(view.getByText("Fact 1.")).toBeTruthy();
  // The server answers; the list isn't read again yet.
  hold.reads = door();
  hold.writes.open();
  await waitFor(() => expect(deleted).toEqual(["m1"]));
  await waitFor(() => expect(view.queryByText("Fact 1.")).toBeNull());
  expect(rows(view)).toBe(2);
  hold.reads.open();
});

test("the switch moves when pressed, and goes back with the server's reason when refused", async () => {
  const { hold } = serving(ALL.slice(0, 3));
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 1.");
  const toggle = () =>
    view.getByRole("switch", { name: "Use this memory: Fact 1." });
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  hold.writes = door();
  hold.reads = door();
  await user.click(toggle());
  // Drawn off before the server answers.
  await waitFor(() =>
    expect(toggle().getAttribute("aria-checked")).toBe("false"),
  );
  // Refused: back on, with the server's sentence.
  hold.refuse = "This memory changed elsewhere.";
  hold.writes.open();
  expect(await view.findByText("This memory changed elsewhere.")).toBeTruthy();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  hold.reads.open();
});

test("new words show from the server's answer, before the list is read again", async () => {
  const { hold } = serving(ALL.slice(0, 3));
  const view = draw(<MemoryList />);
  const user = userEvent.setup({ document });
  await view.findByText("Fact 1.");
  hold.reads = door();
  await user.click(view.getAllByRole("button", { name: "Edit" })[1]!);
  const words = await view.findByRole("textbox");
  await user.clear(words);
  await user.type(words, "Fact 1, edited.");
  await user.click(view.getByRole("button", { name: "Save" }));
  expect(await view.findByText("Fact 1, edited.")).toBeTruthy();
  expect(view.queryByText("Fact 1.")).toBeNull();
  hold.reads.open();
});

test("a fact added shows on the list from the server's answer, newest first", async () => {
  const { hold } = serving(ALL.slice(0, 3));
  const view = draw(
    <>
      <RememberFact />
      <MemoryList />
    </>,
  );
  const user = userEvent.setup({ document });
  await view.findByText("Fact 0.");
  hold.reads = door();
  await user.click(view.getByRole("button", { name: "Add fact" }));
  await user.type(
    await view.findByRole("textbox", {
      name: "Something you want your Bots to know",
    }),
    "I take the train.",
  );
  await user.click(view.getByRole("button", { name: "Remember" }));
  expect(await view.findByText("I take the train.")).toBeTruthy();
  expect(
    view.container.querySelector("[data-slot=item]")?.textContent,
  ).toContain("I take the train.");
  hold.reads.open();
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
