/**
 * Written by scripts/generate-mobile-shared.ts from shared/dock-order.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What the decision dock above the message box shows, and in what order: the rules, kept apart from
 * drawing so they can be pinned against real inputs. The one rule the web app and OpenBot Mobile keep:
 * the phone reads the copy scripts/generate-mobile-shared.ts writes of this file, never a hand copy.
 * The phone kept one, and it fell behind the web app's each time the rule changed.
 *
 * ONE ORDER: what the chat the person is in asks (`here`), then work a Bot drives, where Take over
 * is (`botDriven`), then the rest, each newest first; a request saved for Later goes to the end.
 *
 * A request that arrives never takes the selection (the orchestrator design's R46): it joins after
 * what is shown, before Later, and the count goes up once; what the person is on, and their words,
 * stay. Opening a conversation again restores what it last showed (R45); with nothing remembered it
 * starts on the newest of what the chat asks. Typing never reorders, and while the person writes a reply its
 * request stays selected whatever arrives: a reply always names the request it answers, and one
 * that changes or closes under it keeps the words and says so.
 *
 * Four views: one request at a time (`focus`), every request (`list`), folded to one line
 * (`folded`), and a reply being written to one request (`reply`). A reply in progress is never
 * folded away, by the phone's keyboard or by a short window.
 */

/** One waiting request, as the dock orders it. */
export type DockItem = {
  id: string;
  /** Which version of the request this is: a changed request is a new decision. */
  version: string;
  /** When it was asked, in milliseconds: newer arrivals are shown first among the new. */
  at: number;
  /** Saved for Later (this version of it): shown last, and never demands attention. */
  later: boolean;
  /** Raised in the chat the person is in: first when the dock fills, and named while a reply is written. */
  here?: boolean;
  /**
   * Raised in work a Bot drives, where the dock offers Take over: after the chat's own, before the
   * rest. A Bot's main chat lists its work's and the person's own subthreads' requests; the design's
   * dock leads with the work the Bot drives.
   */
  botDriven?: boolean;
  /**
   * A card drawn here that can't take an answer yet: cards asked in one step are answered one after
   * another, and this one's turn hasn't come. Raised at the same moment as the one that can, it goes
   * after it, so the dock opens on the card the person can answer now. People saw it open on the
   * second, which couldn't take an answer yet, while the first waited in the chat.
   */
  waitsItsTurn?: boolean;
};

/** Where a request goes among those that arrive together: lower first. */
const rank = (item: DockItem) => (item.here ? 0 : item.botDriven ? 1 : 2);
const turn = (item: DockItem) => (item.waitsItsTurn ? 1 : 0);

export type DockView = "focus" | "list" | "folded" | "reply";

/**
 * Why the dock is folded when the person didn't fold it: the phone's keyboard is up, or the window is
 * too short to show it open. Only a fold the dock made itself is undone by itself.
 */
export type AutoFold = "none" | "keyboard" | "short";

export type DockState = {
  /** Request ids, in the order they are shown. */
  order: string[];
  /** The ids saved for Later, of the requests shown. */
  later: string[];
  selectedId: string | null;
  view: DockView;
  /** The view a fold or a reply goes back to. */
  openView: "focus" | "list";
  autoFold: AutoFold;
  /** The request a reply is being written to, while one is. */
  replyId: string | null;
  /**
   * What the chat the person is in asked while they wrote a reply to something else: named, one
   * press away.
   */
  heldHere?: string;
  /** The person chose what is shown (paged, picked from the list, brought back): nothing moves it. */
  picked?: boolean;
};

export const EMPTY_DOCK: DockState = {
  order: [],
  later: [],
  selectedId: null,
  view: "focus",
  openView: "focus",
  autoFold: "none",
  replyId: null,
};

export type DockAction =
  /**
   * The requests waiting now, as the server says. `remembered` is the request this conversation had
   * selected last time; `short` whether the window is too short to show the dock open.
   */
  | {
      type: "sync";
      items: readonly DockItem[];
      remembered?: string | null;
      /** When the newest request counted was raised, as the memory kept it (dock-memory.ts). */
      rememberedSeen?: number | null;
      /** The ids already counted, in the order the person last saw them. */
      rememberedOrder?: readonly string[] | null;
      short?: boolean;
    }
  | { type: "select"; id: string }
  | { type: "page"; step: 1 | -1 }
  | { type: "show"; view: "focus" | "list" }
  | { type: "fold" }
  | { type: "unfold" }
  | { type: "reply"; id: string }
  | { type: "closeReply" }
  /** Saved for Later: it goes to the end, and the first request still waiting is selected. */
  | { type: "later"; id: string }
  /** Brought back from Later: to the front, selected. */
  | { type: "bringBack"; id: string }
  /** The phone's keyboard came up over a field (`open`), or went down (after its settle delay). */
  | { type: "keyboard"; open: boolean }
  /** The window became too short to show the dock open, or tall enough again. */
  | { type: "short"; short: boolean; dockFocused?: boolean };

const without = (ids: readonly string[], id: string) =>
  ids.filter((one) => one !== id);

/** Active first, Later last, each keeping its own order. */
function laterLast(order: readonly string[], later: ReadonlySet<string>) {
  return [
    ...order.filter((id) => !later.has(id)),
    ...order.filter((id) => later.has(id)),
  ];
}

/** The request to select when there is no choice to keep: the first still waiting, or none. */
function firstWaiting(order: readonly string[], later: ReadonlySet<string>) {
  return order.find((id) => !later.has(id)) ?? order[0] ?? null;
}

/**
 * REQUESTS RAISED TOGETHER FOLLOW WHOSE TURN IT IS. Cards a Bot asks in one step are raised at the
 * same moment and answered one after another, and which of them can take an answer changes as they
 * are answered. The dock's read of the list and the first card coming live land in either order, so
 * among requests raised at one moment, the one that can take an answer goes first every time, not
 * only when it came live before the list was read: the dock opened on the second card, which couldn't
 * take an answer yet, whenever the list was read first.
 */
function turnsInOrder(
  order: readonly string[],
  items: ReadonlyMap<string, DockItem>,
): string[] {
  const sorted = [...order];
  let start = 0;
  while (start < sorted.length) {
    const at = items.get(sorted[start] ?? "")?.at;
    let end = start + 1;
    while (end < sorted.length && items.get(sorted[end] ?? "")?.at === at)
      end += 1;
    if (end - start > 1) {
      const together = sorted
        .slice(start, end)
        .sort(
          (a, b) =>
            (items.get(a)?.waitsItsTurn ? 1 : 0) -
            (items.get(b)?.waitsItsTurn ? 1 : 0),
        );
      sorted.splice(start, end - start, ...together);
    }
    start = end;
  }
  return sorted;
}

/** The requests that arrived and left, and the order that keeps everybody's place. */
function sync(
  state: DockState,
  action: Extract<DockAction, { type: "sync" }>,
): DockState {
  const items = new Map(action.items.map((item) => [item.id, item]));
  const later = new Set(
    action.items.filter((item) => item.later).map((item) => item.id),
  );
  const restored = state.order.length === 0 ? action.rememberedOrder : null;
  const known = new Set(restored ?? state.order);
  const shown = [...known].filter((id) => items.has(id));
  const arrivals = action.items
    .filter((item) => !known.has(item.id))
    .sort((a, b) => rank(a) - rank(b) || b.at - a.at || turn(a) - turn(b));
  const arrived = arrivals.map((item) => item.id);
  // What the chat the person is in just asked, named while a reply is written (never selected).
  const askedHere = arrivals.filter((item) => item.here).map((item) => item.id);
  // New questions here lead on reopening. Once open, arrivals follow what is shown (R46).
  const order = laterLast(
    turnsInOrder(
      restored
        ? [...askedHere, ...shown, ...arrived.slice(askedHere.length)]
        : [...shown, ...arrived],
      items,
    ),
    later,
  );
  const firstFill = state.order.length === 0 && order.length > 0;

  if (order.length === 0)
    return {
      ...EMPTY_DOCK,
      autoFold: state.autoFold,
      openView: state.openView,
    };

  // Writing a reply: its request stays selected, the reply stays open, whatever arrived.
  const replyId =
    state.replyId && items.has(state.replyId) ? state.replyId : null;
  if (replyId)
    return {
      ...state,
      order,
      later: order.filter((id) => later.has(id)),
      selectedId: replyId,
      replyId,
      view: "reply",
      heldHere:
        askedHere.find((id) => !later.has(id)) ??
        (state.heldHere && items.has(state.heldHere)
          ? state.heldHere
          : undefined),
    };

  let selectedId = state.selectedId;
  let view: DockView = state.view === "reply" ? state.openView : state.view;
  if (!selectedId || !items.has(selectedId)) {
    const remembered =
      action.remembered && items.has(action.remembered)
        ? action.remembered
        : null;
    if (remembered && !later.has(remembered)) selectedId = remembered;
    else if (selectedId && state.order.includes(selectedId)) {
      // The selected request left: the one now in its place, or the first still waiting.
      const at = state.order.indexOf(selectedId);
      const next = order[at % order.length] ?? null;
      selectedId = next && !later.has(next) ? next : firstWaiting(order, later);
    } else selectedId = firstWaiting(order, later);
  }
  /*
   * Opening the chat shows what it showed last (R45). What the chat asked while the person was away,
   * absent from the saved order (or newer than an earlier build's `rememberedSeen`), comes first:
   * a dock that opened on the remembered one took the reply typed for the chat's own question
   * (seen in real use). A memory that
   * kept nothing of what was counted (an earlier build's) gives way to the chat's own, unless it is
   * the chat's own. Only on opening: a request that arrives later never takes the selection (R46).
   */
  if (firstFill && selectedId !== null) {
    const waitingHere = askedHere.filter((id) => !later.has(id));
    const seen = action.rememberedSeen ?? null;
    if (selectedId === action.remembered && seen !== null) {
      const askedSince = waitingHere.find(
        (id) =>
          restored != null ||
          (items.get(id)?.at ?? Number.NEGATIVE_INFINITY) > seen,
      );
      if (askedSince) selectedId = askedSince;
    } else if (items.get(selectedId)?.here !== true && waitingHere[0])
      selectedId = waitingHere[0];
  }
  /*
   * What the dock chose itself, a card that waits its turn, gives way to the one raised with it that
   * can take an answer now. Never what the person chose: a card they paged to stays.
   */
  const shownItem = selectedId ? items.get(selectedId) : undefined;
  const picked = selectedId === state.selectedId && state.picked === true;
  if (shownItem?.waitsItsTurn && !picked) {
    const now = order.find((id) => {
      const one = items.get(id);
      return (
        one !== undefined &&
        one.at === shownItem.at &&
        !one.waitsItsTurn &&
        !later.has(id)
      );
    });
    if (now) selectedId = now;
  }
  // Only Later was left, folded away; a request that needs the person arrived: show it.
  const onlyLaterBefore =
    state.order.length > 0 &&
    state.order.every((id) => state.later.includes(id));
  const newWaiting = arrived.find((id) => !later.has(id));
  if (
    onlyLaterBefore &&
    newWaiting &&
    view === "folded" &&
    state.autoFold === "none"
  ) {
    selectedId = newWaiting;
    view = state.openView;
  }
  // Everything left is for Later: fold to one line, which doesn't ask for attention.
  if (selectedId && later.has(selectedId) && order.every((id) => later.has(id)))
    view = "folded";

  // A list of one is the request itself.
  if (view === "list" && order.length < 2) view = "focus";
  let autoFold = state.autoFold;
  if ((firstFill || arrived.length > 0) && action.short && view !== "folded") {
    view = "folded";
    autoFold = "short";
  }
  return {
    ...state,
    order,
    later: order.filter((id) => later.has(id)),
    selectedId,
    replyId: null,
    view,
    autoFold,
    heldHere: undefined,
    picked: selectedId === state.selectedId && state.picked === true,
  };
}

export function dockReducer(state: DockState, action: DockAction): DockState {
  switch (action.type) {
    case "sync":
      return sync(state, action);
    case "select": {
      if (!state.order.includes(action.id)) return state;
      if (state.view === "reply") return state;
      return {
        ...state,
        selectedId: action.id,
        view: "focus",
        openView: "focus",
        picked: true,
      };
    }
    case "page": {
      if (state.view !== "focus" || !state.selectedId) return state;
      // Paging stays within the group the selected request is in: waiting, or Later.
      const later = new Set(state.later);
      const inLater = later.has(state.selectedId);
      const group = state.order.filter((id) => later.has(id) === inLater);
      const at = group.indexOf(state.selectedId);
      const next = group[(at + action.step + group.length) % group.length];
      return next ? { ...state, selectedId: next, picked: true } : state;
    }
    case "show":
      if (state.view === "reply") return state;
      return {
        ...state,
        view: action.view,
        openView: action.view,
        autoFold: "none",
      };
    case "fold":
      if (state.view === "reply") return state;
      return {
        ...state,
        view: "folded",
        openView: state.view === "folded" ? state.openView : state.view,
        autoFold: "none",
      };
    case "unfold":
      if (state.view !== "folded") return state;
      return { ...state, view: state.openView, autoFold: "none" };
    case "reply":
      if (!state.order.includes(action.id)) return state;
      return {
        ...state,
        selectedId: action.id,
        replyId: action.id,
        view: "reply",
        autoFold: "none",
      };
    case "closeReply": {
      if (state.view !== "reply") return state;
      // What the chat asked meanwhile stays counted, one press away; the dock stays where it was (R46).
      return {
        ...state,
        replyId: null,
        view: "focus",
        openView: "focus",
        heldHere: undefined,
      };
    }
    case "later": {
      if (!state.order.includes(action.id)) return state;
      const later = new Set([...state.later, action.id]);
      const order = laterLast(
        [...without(state.order, action.id), action.id],
        later,
      );
      const selectedId = firstWaiting(order, later);
      const allLater = order.every((id) => later.has(id));
      return {
        ...state,
        order,
        later: order.filter((id) => later.has(id)),
        selectedId,
        replyId: state.replyId === action.id ? null : state.replyId,
        view: allLater
          ? "folded"
          : state.view === "reply" && state.replyId === action.id
            ? "focus"
            : state.view,
      };
    }
    case "bringBack": {
      if (!state.order.includes(action.id)) return state;
      const later = new Set(without(state.later, action.id));
      const order = laterLast(
        [action.id, ...without(state.order, action.id)],
        later,
      );
      return {
        ...state,
        order,
        later: order.filter((id) => later.has(id)),
        selectedId: action.id,
        view: state.view === "reply" ? "reply" : "focus",
        openView: "focus",
        autoFold: "none",
        picked: true,
      };
    }
    case "keyboard":
      if (action.open) {
        // A reply in progress is never folded: the keyboard is up for it.
        if (state.view === "reply" || state.view === "folded") return state;
        return {
          ...state,
          view: "folded",
          openView: state.view,
          autoFold: "keyboard",
        };
      }
      if (state.autoFold !== "keyboard") return state;
      return { ...state, view: state.openView, autoFold: "none" };
    case "short":
      if (action.short) {
        if (
          state.view === "reply" ||
          state.view === "folded" ||
          action.dockFocused
        )
          return state;
        return {
          ...state,
          view: "folded",
          openView: state.view,
          autoFold: "short",
        };
      }
      if (state.autoFold !== "short") return state;
      return { ...state, view: state.openView, autoFold: "none" };
  }
}

/**
 * Where the selected request sits, as the pager says it: "2 / 3" among the requests waiting (or
 * among those for Later), with how many are in the other group.
 */
export function dockPaging(state: DockState): {
  position: number;
  total: number;
  inLater: boolean;
  others: number;
} | null {
  if (!state.selectedId) return null;
  const later = new Set(state.later);
  const inLater = later.has(state.selectedId);
  const group = state.order.filter((id) => later.has(id) === inLater);
  return {
    position: group.indexOf(state.selectedId) + 1,
    total: group.length,
    inLater,
    others: state.order.length - group.length,
  };
}
