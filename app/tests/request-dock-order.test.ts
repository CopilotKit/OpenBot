import { describe, expect, test } from "bun:test";
import {
  type DockAction,
  type DockItem,
  type DockState,
  dockPaging,
  dockReducer,
  EMPTY_DOCK,
} from "@/lib/requests/dock-order";

/**
 * The decision dock's order and views, as a person meets them: a request already shown keeps its
 * place, new ones join newest first, Later goes last, typing never reorders, a reply is never folded
 * away, and a short window or the phone's keyboard folds only what the dock opened itself.
 */

const item = (id: string, at: number, later = false): DockItem => ({
  id,
  version: "1",
  at,
  later,
});

const run = (state: DockState, ...actions: DockAction[]) =>
  actions.reduce(dockReducer, state);

const sync = (
  items: DockItem[],
  extra: Partial<Extract<DockAction, { type: "sync" }>> = {},
): DockAction => ({ type: "sync", items, ...extra });

describe("the dock's order", () => {
  test("the first requests are shown newest first, the newest selected", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 1), item("b", 3), item("c", 2)]),
    );
    expect(state.order).toEqual(["b", "c", "a"]);
    expect(state.selectedId).toBe("b");
    expect(state.view).toBe("focus");
  });

  test("requests already shown keep their place; new ones join after them, newest first", () => {
    const first = run(EMPTY_DOCK, sync([item("a", 1), item("b", 2)]));
    const next = run(
      first,
      sync([item("a", 1), item("b", 2), item("c", 5), item("d", 9)]),
    );
    expect(next.order).toEqual(["b", "a", "d", "c"]);
    // The selection never moves to what arrived.
    expect(next.selectedId).toBe("b");
  });

  test("in a Bot's main chat, work its Bot drives leads, then the person's own, each newest first; nothing shown moves", () => {
    const driven = (id: string, at: number): DockItem => ({
      ...item(id, at),
      botDriven: true,
    });
    const first = run(
      EMPTY_DOCK,
      sync([item("mine-new", 9), driven("bot-old", 1), driven("bot-new", 5)]),
    );
    expect(first.order).toEqual(["bot-new", "bot-old", "mine-new"]);
    // The first card is the Bot's work, where Take over is.
    expect(first.selectedId).toBe("bot-new");
    // What arrives later joins after what is shown, the Bot's work first among it.
    const next = run(
      first,
      sync([
        item("mine-new", 9),
        driven("bot-old", 1),
        driven("bot-new", 5),
        item("mine-later", 12),
        driven("bot-later", 10),
      ]),
    );
    expect(next.order).toEqual([
      "bot-new",
      "bot-old",
      "mine-new",
      "bot-later",
      "mine-later",
    ]);
    expect(next.selectedId).toBe("bot-new");
  });

  test("what the chat you're in asks comes first, then the Bot's work, then the rest", () => {
    const state = run(
      EMPTY_DOCK,
      sync([
        item("mine", 9),
        { ...item("bot", 5), botDriven: true },
        { ...item("here", 1), here: true },
      ]),
    );
    expect(state.order).toEqual(["here", "bot", "mine"]);
    expect(state.selectedId).toBe("here");
  });

  // Staging build 270: the count went up, the dock stayed on an older question, and the reply typed
  // for the new one answered the older one.
  test("a request the chat you're in just raised goes to the front and is shown", () => {
    const work = [1, 2, 3].map((at) => ({
      ...item(`work-${at}`, at),
      botDriven: true,
    }));
    const first = run(EMPTY_DOCK, sync(work), { type: "page", step: 1 });
    expect(first.selectedId).toBe("work-2");
    const next = run(
      first,
      sync([...work, { ...item("city", 20), here: true }]),
    );
    expect(next.order).toEqual(["city", "work-3", "work-2", "work-1"]);
    expect(next.selectedId).toBe("city");
    // Anything else that arrives joins after, and never takes the selection.
    const later = run(
      next,
      sync([
        ...next.order.map((id) => ({ ...item(id, 1) })),
        item("other", 30),
      ]),
    );
    expect(later.selectedId).toBe("city");
    expect(later.order.at(-1)).toBe("other");
  });

  // Staging build 282: opening a Bot's main chat, the dock went to the request it remembered from
  // last time (3 of 9, a background check's), and the reply typed for the chat's own question
  // answered that one.
  test("opening a chat shows what it asks first, before a request remembered from elsewhere", () => {
    const work = Array.from({ length: 9 }, (_, at) => ({
      ...item(`work-${at}`, at),
      botDriven: true,
    }));
    const city = { ...item("city", 20), here: true };
    const opened = run(
      EMPTY_DOCK,
      sync([...work, city], { remembered: "work-6" }),
    );
    expect(opened.order[0]).toBe("city");
    expect(opened.selectedId).toBe("city");
    expect(dockPaging(opened)).toMatchObject({ position: 1, total: 10 });
    // What the chat itself asked, remembered, stays: a subthread's dock, where everything is its own.
    const own = [1, 2, 3].map((at) => ({
      ...item(`own-${at}`, at),
      here: true,
    }));
    expect(run(EMPTY_DOCK, sync(own, { remembered: "own-1" })).selectedId).toBe(
      "own-1",
    );
    // With nothing asked here, the remembered request is shown, as before.
    expect(
      run(EMPTY_DOCK, sync(work, { remembered: "work-6" })).selectedId,
    ).toBe("work-6");
  });

  test("while a reply is being written it stays on its request, whatever the chat asks", () => {
    const work = [{ ...item("work", 1), botDriven: true }];
    const state = run(
      EMPTY_DOCK,
      sync(work),
      { type: "reply", id: "work" },
      sync([...work, { ...item("units", 30), here: true }]),
    );
    expect(state.view).toBe("reply");
    expect(state.replyId).toBe("work");
    expect(state.selectedId).toBe("work");
    // Counted, at the front, and shown once the reply is done: sent, or closed.
    expect(state.order).toEqual(["units", "work"]);
    expect(
      run(state, sync([{ ...item("units", 30), here: true }])).selectedId,
    ).toBe("units");
    const closed = run(state, { type: "closeReply" });
    expect([closed.view, closed.selectedId]).toEqual(["focus", "units"]);
  });

  test("Later goes last, and the first request still waiting is selected", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2), item("c", 1)]),
      { type: "later", id: "a" },
    );
    expect(state.order).toEqual(["b", "c", "a"]);
    expect(state.later).toEqual(["a"]);
    expect(state.selectedId).toBe("b");
  });

  test("a request the server says is for Later stays last when new ones arrive", () => {
    const first = run(EMPTY_DOCK, sync([item("a", 3, true), item("b", 2)]));
    expect(first.order).toEqual(["b", "a"]);
    const next = run(
      first,
      sync([item("a", 3, true), item("b", 2), item("c", 9)]),
    );
    expect(next.order).toEqual(["b", "c", "a"]);
  });

  test("brought back from Later, a request goes to the front, selected", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2)]),
      { type: "later", id: "a" },
      { type: "bringBack", id: "a" },
    );
    expect(state.order).toEqual(["a", "b"]);
    expect(state.later).toEqual([]);
    expect(state.selectedId).toBe("a");
  });

  test("only Later left: the dock folds to one line; a new request opens it on that one", () => {
    const folded = run(EMPTY_DOCK, sync([item("a", 3)]), {
      type: "later",
      id: "a",
    });
    expect(folded.view).toBe("folded");
    const opened = run(folded, sync([item("a", 3, true), item("b", 9)]));
    expect(opened.view).toBe("focus");
    expect(opened.selectedId).toBe("b");
  });

  test("the selected request answered elsewhere: the one now in its place is selected", () => {
    const first = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2), item("c", 1)]),
      { type: "select", id: "b" },
    );
    const next = run(first, sync([item("a", 3), item("c", 1)]));
    expect(next.order).toEqual(["a", "c"]);
    expect(next.selectedId).toBe("c");
  });

  test("every request answered: nothing is selected and the dock is empty", () => {
    const state = run(EMPTY_DOCK, sync([item("a", 1)]), sync([]));
    expect(state.order).toEqual([]);
    expect(state.selectedId).toBeNull();
  });

  test("a conversation opened again selects the request it had selected", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2)], { remembered: "b" }),
    );
    expect(state.selectedId).toBe("b");
  });

  test("a remembered request since saved for Later isn't selected over one waiting", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2, true)], { remembered: "b" }),
    );
    expect(state.selectedId).toBe("a");
  });
});

describe("replying", () => {
  test("a request that arrives while the person writes a reply never takes the selection", () => {
    const writing = run(EMPTY_DOCK, sync([item("a", 3), item("b", 2)]), {
      type: "reply",
      id: "b",
    });
    const next = run(writing, sync([item("a", 3), item("b", 2), item("c", 9)]));
    expect(next.view).toBe("reply");
    expect(next.selectedId).toBe("b");
    expect(next.order).toEqual(["a", "b", "c"]);
  });

  test("a reply in progress is never folded by the keyboard or a short window", () => {
    const writing = run(EMPTY_DOCK, sync([item("a", 3)]), {
      type: "reply",
      id: "a",
    });
    expect(run(writing, { type: "keyboard", open: true }).view).toBe("reply");
    expect(run(writing, { type: "short", short: true }).view).toBe("reply");
    expect(run(writing, { type: "fold" }).view).toBe("reply");
  });

  test("closing a reply goes back to the request", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3)]),
      { type: "reply", id: "a" },
      { type: "closeReply" },
    );
    expect(state.view).toBe("focus");
    expect(state.replyId).toBeNull();
    expect(state.selectedId).toBe("a");
  });

  test("the request being replied to answered elsewhere: the reply closes", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2)]),
      { type: "reply", id: "a" },
      sync([item("b", 2)]),
    );
    expect(state.view).toBe("focus");
    expect(state.replyId).toBeNull();
    expect(state.selectedId).toBe("b");
  });
});

describe("folding", () => {
  test("the phone's keyboard folds the list, and only its own fold opens again", () => {
    const list = run(EMPTY_DOCK, sync([item("a", 3), item("b", 2)]), {
      type: "show",
      view: "list",
    });
    const up = run(list, { type: "keyboard", open: true });
    expect(up.view).toBe("folded");
    expect(up.autoFold).toBe("keyboard");
    expect(run(up, { type: "keyboard", open: false }).view).toBe("list");
    // Folded by the person: the keyboard going down leaves it folded.
    const byHand = run(
      list,
      { type: "fold" },
      { type: "keyboard", open: false },
    );
    expect(byHand.view).toBe("folded");
  });

  test("a short window folds the dock when requests arrive, and opens it when tall again", () => {
    const short = run(EMPTY_DOCK, sync([item("a", 3)], { short: true }));
    expect(short.view).toBe("folded");
    expect(short.autoFold).toBe("short");
    expect(run(short, { type: "short", short: false }).view).toBe("focus");
  });

  test("a window made short folds the dock, unless the person is in it", () => {
    const open = run(EMPTY_DOCK, sync([item("a", 3)]));
    expect(run(open, { type: "short", short: true }).view).toBe("folded");
    expect(
      run(open, { type: "short", short: true, dockFocused: true }).view,
    ).toBe("focus");
  });
});

describe("paging", () => {
  test("pages within the waiting requests, and says how many are for Later", () => {
    const state = run(
      EMPTY_DOCK,
      sync([item("a", 3), item("b", 2), item("c", 1, true)]),
    );
    expect(dockPaging(state)).toEqual({
      position: 1,
      total: 2,
      inLater: false,
      others: 1,
    });
    const paged = run(
      state,
      { type: "page", step: 1 },
      { type: "page", step: 1 },
    );
    expect(paged.selectedId).toBe("a");
    expect(run(state, { type: "page", step: -1 }).selectedId).toBe("b");
  });
});
