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
