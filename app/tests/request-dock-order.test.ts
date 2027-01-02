import { describe, expect, test } from "bun:test";
import {
  type DockAction,
  type DockItem,
  type DockState,
  dockPaging,
  dockReducer,
  EMPTY_DOCK,
} from "@openbot/shared/dock-order";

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

  /*
   * What a Bot asks in one step is raised at one moment, listed by the server in the order the model
   * asked it. The dock keeps that order, whatever else it knows: it opened on question 2 reading
   * "1 / 2" when it ordered them its own way. A card the dock chose that waits its turn gives way to
   * the one that can take an answer, without moving; one the person paged to stays.
   */
  test("of requests raised together, the server's order stands, and the dock opens on the first", () => {
    const card = (id: string, waitsItsTurn: boolean): DockItem => ({
      ...item(id, 7),
      here: true,
      waitsItsTurn,
    });
    const read = run(
      EMPTY_DOCK,
      sync([card("colour", false), card("size", false), card("time", false)]),
    );
    expect(read.order).toEqual(["colour", "size", "time"]);
    expect(read.selectedId).toBe("colour");
    // The first comes live, the others wait their turn: nothing moves.
    const live = run(
      read,
      sync([card("colour", false), card("size", true), card("time", true)]),
    );
    expect(live.order).toEqual(["colour", "size", "time"]);
    expect(live.selectedId).toBe("colour");
    // Shown one that waits, of its own choosing: the live one, in its place.
    const chose = run(
      { ...read, selectedId: "size" },
      sync([card("colour", false), card("size", true), card("time", true)]),
    );
    expect(chose.order).toEqual(["colour", "size", "time"]);
    expect(chose.selectedId).toBe("colour");
    // The person paged to the one that waits: it stays.
    const paged = run(read, { type: "select", id: "size" });
    expect(
      run(
        paged,
        sync([card("colour", false), card("size", true), card("time", true)]),
      ).selectedId,
    ).toBe("size");
  });

  // Two questions of one step share its moment; their ids sort the other way, as random ids do half
  // the time. The dock opened on question 2 reading "1 / 2" in one browser (staging, 2 Jan 2027).
  test("two questions of one step, ids reversed: the dock opens on question 1 as 1 / 2, and pages to question 2", () => {
    const at = Date.parse("2027-01-02T10:00:00.000Z");
    const asked = [
      { ...item("rq_00zz-question-1", at), here: true },
      { ...item("rq_00aa-question-2", at), here: true },
    ];
    const opened = run(EMPTY_DOCK, sync(asked));
    expect(opened.order).toEqual(["rq_00zz-question-1", "rq_00aa-question-2"]);
    expect(opened.selectedId).toBe("rq_00zz-question-1");
    expect(dockPaging(opened)).toMatchObject({ position: 1, total: 2 });
    const paged = run(opened, { type: "page", step: 1 });
    expect(paged.selectedId).toBe("rq_00aa-question-2");
    expect(dockPaging(paged)).toMatchObject({ position: 2, total: 2 });
    // A reload reads them again in the server's order and opens on question 1 again.
    expect(run(EMPTY_DOCK, sync(asked)).selectedId).toBe("rq_00zz-question-1");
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

  // The orchestrator design's R46: a new request joins the group, before Later; what the person is
  // on stays, and the count goes up once. Seen in real use: a request the chat raised took the dock
  // live (1 of 5), and a reload went back to the older one (2 of 5).
  test("a request that arrives never takes the selection, the chat's own included", () => {
    const work = [1, 2, 3].map((at) => ({
      ...item(`work-${at}`, at),
      botDriven: true,
    }));
    const first = run(EMPTY_DOCK, sync(work), { type: "page", step: 1 });
    expect(first.selectedId).toBe("work-2");
    expect(dockPaging(first)).toMatchObject({ position: 2, total: 3 });
    const saved = { ...item("saved", 0), later: true };
    const next = run(
      first,
      sync([...work, saved, { ...item("city", 20), here: true }]),
    );
    expect(next.order).toEqual(["work-3", "work-2", "work-1", "city", "saved"]);
    expect(next.selectedId).toBe("work-2");
    // Counted once, in the group it joined; what is in Later is counted apart.
    expect(dockPaging(next)).toMatchObject({
      position: 2,
      total: 4,
      others: 1,
    });
    // Anything else that arrives joins after it too.
    const later = run(
      next,
      sync([
        ...work,
        saved,
        { ...item("city", 20), here: true },
        item("other", 30),
      ]),
    );
    expect(later.selectedId).toBe("work-2");
    expect(later.order).toEqual([
      "work-3",
      "work-2",
      "work-1",
      "city",
      "other",
      "saved",
    ]);
  });

  // Seen in real use: opening a Bot's main chat, the dock went to the request it remembered from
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
    // What the chat asked was counted when the dock last showed the remembered one: it opens there
    // again (R45, R46; in real use it opened elsewhere after a reload).
    const counted = run(
      EMPTY_DOCK,
      sync([...work, city], { remembered: "work-6", rememberedSeen: 20 }),
    );
    expect(counted.selectedId).toBe("work-6");
    // Asked after that, while the person was away: it comes first, the newest of them.
    const away = run(
      EMPTY_DOCK,
      sync([...work, city, { ...item("units", 30), here: true }], {
        remembered: "work-6",
        rememberedSeen: 20,
      }),
    );
    expect(away.selectedId).toBe("units");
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
    // Counted after it and named; the reply sent, the next takes its place (R48).
    expect(state.order).toEqual(["work", "units"]);
    expect(state.heldHere).toBe("units");
    expect(
      run(state, sync([{ ...item("units", 30), here: true }])).selectedId,
    ).toBe("units");
    // Closed without sending, the dock stays where it was (R46).
    const closed = run(state, { type: "closeReply" });
    expect([closed.view, closed.selectedId]).toEqual(["focus", "work"]);
  });

  test("reopening keeps each counted request in place, drops closed ones and leads with new questions here", () => {
    const work = [
      { ...item("work-1", 5), botDriven: true },
      { ...item("work-2", 8), botDriven: true },
    ];
    const city = { ...item("city", 10), here: true };
    const kept = {
      remembered: "work-2",
      rememberedSeen: 10,
      rememberedOrder: ["closed", "work-2", "work-1", "city"],
    };
    const reopened = run(EMPTY_DOCK, sync([city, ...work], kept));
    expect(reopened.order).toEqual(["work-2", "work-1", "city"]);
    expect(dockPaging(reopened)).toMatchObject({ position: 1, total: 3 });
    // Two questions can share a timestamp. Only the second arrived while the chat was closed.
    const units = { ...item("units", 10), here: true };
    const more = run(EMPTY_DOCK, sync([city, units, ...work], kept));
    expect(more.order).toEqual(["units", "work-2", "work-1", "city"]);
    expect(more.selectedId).toBe("units");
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
