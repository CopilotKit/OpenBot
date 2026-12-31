import {
  clamp,
  LIFT,
  pinDropValid,
  pinEdgeScroll,
  pinSettle,
  pinTarget,
  type Slot,
  SWALLOW_CLICK_MS,
  slot,
} from "@/lib/sidebar-layout/drag-maths";

/**
 * DRAGGING A PINNED SUBTHREAD INTO A NEW PLACE. A mouse takes the whole row, a finger only the grip,
 * so the rest of a row still scrolls on a phone. The row follows the pointer, its neighbours give way
 * at their midpoints, and the list scrolls at its edge while the row is held there. Let go on the
 * list, it lands; Escape, Tab, leaving the window or losing the pointer puts everything back and
 * changes nothing. The numbers are `drag-maths.ts`; this is the pointer handling around them.
 */

/**
 * A row's id, as the list marks it. A row may sit in a wrapper of its own (a phone's swipe): the
 * wrapper is what moves, and the id is read from the row inside it.
 */
function keyOf(el: HTMLElement): string | undefined {
  return (
    el.dataset.chatKey ??
    el.querySelector<HTMLElement>("[data-chat-key]")?.dataset.chatKey
  );
}

/** What moves for the row `inner` is part of: the child of `root` it is in. */
function slotIn(root: HTMLElement, inner: Element): HTMLElement | null {
  let el: Element | null = inner;
  while (el && el.parentElement !== root) el = el.parentElement;
  return el instanceof HTMLElement ? el : null;
}

let active: { lifted: boolean } | null = null;

/** Whether a pinned row is held right now: the list holds its repaints until it lands. */
export function pinDragActive(): boolean {
  return active?.lifted === true;
}

const reduced = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

const put = (el: HTMLElement, y: number) => {
  el.style.translate = `0 ${y}px`;
};

const settling = new WeakMap<HTMLElement, number>();

/** Stop a row's settle and put it at rest. */
export function stopRow(el: HTMLElement) {
  cancelAnimationFrame(settling.get(el) ?? 0);
  settling.delete(el);
  el.style.removeProperty("translate");
}

/** Let a row settle from `y` px away back to rest, on a spring, frame by frame. */
export function settleRow(el: HTMLElement, y: number, velocity: number) {
  stopRow(el);
  if (Math.abs(y) < 0.5 || reduced()) return;
  const curve = pinSettle(y, velocity);
  const then = performance.now();
  const follow = (now: number) => {
    const frame = curve(now - then);
    if (!el.isConnected || frame.done || reduced()) {
      stopRow(el);
      return;
    }
    put(el, frame.value);
    settling.set(el, requestAnimationFrame(follow));
  };
  follow(then);
}

/** The pinned rows drawn in `root`, in order. */
export function pinRows(root: HTMLElement): HTMLElement[] {
  return Array.from(root.children).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement &&
      keyOf(el) !== undefined &&
      !el.hidden &&
      el.getClientRects().length > 0,
  );
}

/**
 * The browser may give a click to a different row after the list moved under the pointer. For a
 * moment after a drag a click is swallowed; a fresh press always starts clean.
 */
function swallowClick() {
  const guard = new AbortController();
  const options = { capture: true, signal: guard.signal };
  const reset = () => guard.abort();
  window.addEventListener("pointerdown", reset, options);
  window.addEventListener(
    "click",
    (event) => {
      if (event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      reset();
    },
    options,
  );
  setTimeout(reset, SWALLOW_CLICK_MS.pin);
}

export type PinDrop = {
  /** The row's id. */
  key: string;
  /** Where it was, and where it lands, among the pins shown. */
  from: number;
  to: number;
  /** Each row's top on screen as it was let go, for the settle once the list has its new order. */
  prior: Map<string, number>;
  /** How fast the row was moving when let go, px/s. */
  velocity: number;
};

/**
 * Start following a press on a pinned row. Nothing happens until the pointer has moved `LIFT.pin`
 * pixels, so a press that doesn't move is a click. `drop` is called once for a landing on the list in
 * a new place, with the rows still where they were let go; the caller gives the list its new order
 * and then settles the rows (`settleRows`). `lifted` and `ended` say when the list must hold still.
 */
export function startPinDrag(
  event: PointerEvent,
  root: HTMLElement,
  scroller: HTMLElement | null,
  handlers: {
    lifted: () => void;
    ended: () => void;
    drop: (drop: PinDrop) => void;
  },
) {
  if (
    active ||
    !event.isPrimary ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.target instanceof Element)
  )
    return;
  const target = event.target;
  const grip = target.closest<HTMLElement>(".pin-grip");
  const handle =
    grip ??
    (event.pointerType !== "touch"
      ? target.closest<HTMLElement>("button[data-topic]")
      : null);
  const source = handle ? slotIn(root, handle) : null;
  if (
    !handle ||
    !source ||
    keyOf(source) === undefined ||
    source.hidden ||
    target.closest(".row-tools")
  )
    return;
  const items = pinRows(root);
  if (items.length < 2 || !items.includes(source)) return;

  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  const drag = { lifted: false };
  active = drag;
  const key = keyOf(source) as string;
  const grabbedAt = event.clientY - source.getBoundingClientRect().top;
  let slots: (Slot & { el: HTMLElement; key: string })[] = [];
  let from = 0;
  let to = 0;
  let valid = false;
  let last = 0;
  let scrollFrame = 0;
  const samples: { t: number; y: number }[] = [];

  const lift = () => {
    if (drag.lifted || !source.isConnected) return;
    for (const el of items) stopRow(el);
    drag.lifted = true;
    root.setAttribute("data-reordering", "");
    source.setAttribute("data-lifting", "");
    handlers.lifted();
    const top = root.getBoundingClientRect().top - root.scrollTop;
    slots = items
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          ...slot(rect.top - top, rect.height),
          el,
          key: keyOf(el) as string,
        };
      })
      .sort((a, b) => a.y - b.y);
    from = to = slots.findIndex((one) => one.el === source);
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // A pointer already gone: the next move or the release ends the drag.
    }
  };

  // Keep scrolling at the edge, even while the pointer rests there.
  const edge = (y: number): boolean => {
    if (!scroller) return false;
    const box = scroller.getBoundingClientRect();
    const top = root.getBoundingClientRect().top - root.scrollTop;
    const first = top + (slots[0] as Slot).y;
    const end = top + (slots[slots.length - 1] as Slot).bottom;
    if (y < box.top - 12 || y > box.bottom + 12) return false;
    const before = scroller.scrollTop;
    const now = performance.now();
    const dt = last ? clamp(0, 34, now - last) : 16;
    last = now;
    const amount = pinEdgeScroll(y, box, dt);
    if (amount < 0 && first < box.top)
      scroller.scrollTop -= Math.min(box.top - first, -amount);
    if (amount > 0 && end > box.bottom)
      scroller.scrollTop += Math.min(end - box.bottom, amount);
    return scroller.scrollTop !== before;
  };

  const track = (move: PointerEvent) => {
    if (active !== drag || move.pointerId !== event.pointerId) return;
    if (!root.isConnected || !items.every((el) => el.parentElement === root)) {
      cancel();
      return;
    }
    if (!drag.lifted) {
      if (
        Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) <
        LIFT.pin
      )
        return;
      lift();
      if (!drag.lifted) return;
    }
    const x = move.clientX;
    const y = move.clientY;
    samples.push({ t: move.timeStamp || performance.now(), y });
    while (samples.length > 6) samples.shift();
    cancelAnimationFrame(scrollFrame);
    if (move.type === "pointermove" && scroller) {
      const box = root.getBoundingClientRect();
      if (x >= box.left - 8 && x <= box.right + 8 && edge(y))
        scrollFrame = requestAnimationFrame(() => track(move));
    }
    const rect = root.getBoundingClientRect();
    const start = slots[from] as Slot;
    const first = slots[0] as Slot;
    const end = slots[slots.length - 1] as Slot;
    const local = y - rect.top + root.scrollTop;
    const visible = scroller?.getBoundingClientRect() ?? rect;
    valid = pinDropValid(x, y, local, rect, visible, slots);
    const next = clamp(first.y, end.bottom - start.h, local - grabbedAt);
    put(source, next - start.y);
    const target = pinTarget(slots, from, next);
    if (target.to === to) return;
    to = target.to;
    target.shifts.forEach((shift, j) => {
      if (j !== from) put((slots[j] as (typeof slots)[number]).el, shift);
    });
  };

  const velocityNow = () => {
    const a = samples[0];
    const b = samples[samples.length - 1];
    if (!a || !b || b.t - a.t < 1) return 0;
    return ((b.y - a.y) / (b.t - a.t)) * 1000;
  };

  const finish = (end: PointerEvent | null) => {
    if (active !== drag) return;
    if (end?.type === "pointerup") track(end);
    if (active !== drag) return;
    active = null;
    cancelAnimationFrame(scrollFrame);
    controller.abort();
    try {
      if (handle.hasPointerCapture(event.pointerId))
        handle.releasePointerCapture(event.pointerId);
    } catch {
      // Released already.
    }
    if (!drag.lifted) return;
    swallowClick();
    const commit =
      valid && end?.type === "pointerup" && to !== from && root.isConnected;
    const prior = new Map(
      slots.map(({ el, key: id }) => [id, el.getBoundingClientRect().top]),
    );
    root.removeAttribute("data-reordering");
    source.removeAttribute("data-lifting");
    if (commit) {
      // The rows stay where they were let go until the list has its new order (`settleRows`).
      handlers.ended();
      handlers.drop({ key, from, to, prior, velocity: velocityNow() });
      return;
    }
    for (const el of items) stopRow(el);
    handlers.ended();
    if (!root.isConnected) return;
    settleRows(root, prior, key, velocityNow());
  };
  const cancel = () => finish(null);

  window.addEventListener("pointermove", track, capture);
  const ended = (end: PointerEvent) => {
    // Taking the grip from a nested svg lets go of a finger's own capture: not an end.
    if (end.type === "lostpointercapture" && end.target !== handle) return;
    if (end.pointerId === event.pointerId) finish(end);
  };
  for (const type of [
    "pointerup",
    "pointercancel",
    "lostpointercapture",
  ] as const)
    window.addEventListener(type, ended, capture);
  for (const type of ["blur", "resize", "pagehide"] as const)
    window.addEventListener(type, cancel, { signal: controller.signal });
  document.addEventListener("visibilitychange", cancel, capture);
  window.addEventListener(
    "keydown",
    (key: KeyboardEvent) => {
      if (key.key !== "Escape" && key.key !== "Tab") return;
      if (!drag.lifted && key.key === "Tab") return cancel();
      if (key.key === "Escape") {
        key.preventDefault();
        key.stopImmediatePropagation();
      }
      cancel();
    },
    capture,
  );
}

/**
 * Every row back to rest from where it was on screen (`prior`), on the spring: the row let go keeps
 * its speed. Called once the list has drawn its new order.
 */
export function settleRows(
  root: HTMLElement,
  prior: Map<string, number>,
  key: string,
  velocity: number,
) {
  const rows = pinRows(root);
  for (const el of rows) stopRow(el);
  for (const el of rows) {
    const id = keyOf(el) as string;
    const was = prior.get(id);
    if (was === undefined) continue;
    settleRow(
      el,
      was - el.getBoundingClientRect().top,
      id === key ? velocity : 0,
    );
  }
}
