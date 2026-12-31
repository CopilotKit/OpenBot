import {
  AIM_STICKINESS,
  clamp,
  GAP,
  LIFT,
  PREVIEW_DELAY_MS,
  type RailHit,
  type RailSlot,
  railEdgeScroll,
  railLocate,
  railSettleFrames,
  SWALLOW_CLICK_MS,
} from "@/lib/sidebar-layout/drag-maths";
import type { RailDrop, TopUnit } from "@/lib/sidebar-layout/rail-order";
import type { BotOrder } from "@/lib/sidebar-layout/types";

/**
 * DRAGGING IN THE BOT RAIL. The orb itself follows the hand; the rows it passes part to show where
 * it would land (a line, and a small gap), the centre of another loose Bot's orb offers a new group,
 * a group heading takes it in, and the footer offers Ungroup for a Bot in a group. A group heading
 * carries its whole block. Hit tests use the rows' boxes measured when the drag lifts, never again.
 *
 * Nothing is written until the drop: then the caller asks the server (its answer is shown at once,
 * optimistically), and when the rail draws the new order every row springs from where it was to its
 * new place, on the compositor. Escape, Tab, leaving the window, a resize or a lost pointer cancel
 * it, and a cancel never changes the order.
 *
 * The rows are React's; this only sets attributes and inline translates on them during a drag, and
 * adds its own few marks (the insertion line, the vacancy ring, the pair hint, Ungroup), which it
 * removes when the drag ends.
 *
 * The same drag runs the phone's Bots list (`phone`), on the list it is given, as the design mounts
 * one drag on either list: there a Bot's grip only sorts, its orb also pairs, a group moves by its
 * grip on touch, and the list scrolls with the panel around it.
 */

export type RailDragHooks = {
  /** The phone's Bots list rather than the rail. */
  phone?: boolean;
  /** The orbs-only rail: no names beside the orbs. */
  compact: () => boolean;
  /** Something modal is open: a press there is not a drag. */
  busy: () => boolean;
  /** The Ungroup target, offered in the footer while a grouped Bot is carried. */
  ungroupTarget: () => HTMLElement | null;
  nameOf: (botId: string) => string;
  colorOf: (botId: string) => string;
  order: () => BotOrder;
  onLift: () => void;
  onEnd: () => void;
  announce: (message: string) => void;
  /** A Bot was dropped where it changes the order. */
  onDrop: (botId: string, drop: RailDrop) => void;
  /** A Bot was dropped on another loose Bot's orb: name the new group of the two. */
  onPair: (target: string, botId: string, held: Held) => void;
  /** A group was dropped before or after a top-level place. */
  onGroupDrop: (groupId: string, over: TopUnit, before: boolean) => void;
};

/** The two orbs held together while the new group is named. */
export type Held = {
  /** The group is being made: let go of them when the rail draws it. */
  commit: () => void;
  /** Named or not, the editor closed: put them back unless the group was made. */
  close: () => void;
};

type Frame = Map<Element, number> & { lifted?: Element | null };

type Pending = {
  frame: Frame;
  moving: Element[];
  velocity: number;
  clear: () => void;
  orderAtDrop: BotOrder;
  timer: number;
};

const ROWS = ":scope > [data-bot-row], :scope > [data-group]";

const quietMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What scrolls the list: the list itself on the rail, the panel around it on a phone. */
function viewportFor(el: HTMLElement): HTMLElement {
  for (let n: HTMLElement | null = el; n; n = n.parentElement)
    if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n;
  return el;
}

export function createRailDrag(root: HTMLElement, hooks: RailDragHooks) {
  const phone = hooks.phone === true;
  const fit = phone ? "phone" : "desktop";
  const effects = new WeakMap<Element, Animation>();
  let gesture: { lifted: boolean; cancel: () => void } | null = null;
  let pending: Pending | null = null;

  const visible = () =>
    [...root.querySelectorAll<HTMLElement>(ROWS)].filter(
      (el) => el.offsetHeight > 0,
    );
  const elements = (): HTMLElement[] => {
    const actions = root.parentElement?.querySelector<HTMLElement>(
      "[data-rail-actions]",
    );
    return actions ? [...visible(), actions] : visible();
  };

  function releaseLayer(el: HTMLElement) {
    el.removeAttribute("data-settling");
    el.style.removeProperty("--blockSize");
  }
  function stop(el: HTMLElement) {
    const running = effects.get(el);
    if (running) {
      running.cancel();
      effects.delete(el);
      releaseLayer(el);
    }
  }
  function capture(): Frame {
    const frame: Frame = new Map(
      elements().map((el) => [el, el.getBoundingClientRect().top]),
    );
    frame.lifted = root.querySelector(":scope > [data-lifting]");
    return frame;
  }
  function play(
    el: HTMLElement,
    frames: Keyframe[],
    duration: number,
    easing = "linear",
  ) {
    const animation = el.animate(frames, { duration, easing });
    effects.set(el, animation);
    animation.onfinish = () => {
      if (effects.get(el) !== animation) return;
      effects.delete(el);
      releaseLayer(el);
    };
  }

  /** Spring every row from where it was (`before`) to where it rests now; new rows fade in. */
  function settle(before: Frame, moving: Element[] = [], velocity = 0) {
    if (!root.isConnected) return;
    const els = elements();
    for (const el of els) stop(el);
    if (quietMotion()) return;
    const after = els.map(
      (el) => [el, el.getBoundingClientRect().top] as const,
    );
    // One surface stays over a dropped group until the rows passing behind it have cleared.
    const block = (moving[0] as HTMLElement | undefined)?.hasAttribute(
      "data-group",
    );
    if (block) {
      const first = moving[0] as HTMLElement;
      const last = moving.at(-1) as HTMLElement;
      const size =
        last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
      first.style.setProperty("--blockSize", `${size}px`);
    }
    for (const [el, y] of after) {
      const was = before.get(el);
      if (was === undefined) {
        play(
          el,
          [
            { opacity: 0, translate: "0 -5px" },
            { opacity: 1, translate: "0 0" },
          ],
          175,
          "ease-out",
        );
        continue;
      }
      const distance = was - y;
      const carried = block === true && moving.includes(el);
      if (!carried && Math.abs(distance) < 0.5) continue;
      if (carried) el.dataset.settling = "group";
      const speed =
        moving.includes(el) && Math.abs(distance) > 1 ? velocity : 0;
      const { duration, frames } = railSettleFrames(distance, speed, carried);
      if (el === before.lifted) el.setAttribute("data-settling", "");
      play(
        el,
        frames.map((value) => ({ translate: `0 ${value}px` })),
        duration,
      );
    }
  }

  /** Let the order the rail now draws take over from a drop's preview. */
  function flush() {
    const held = pending;
    if (!held) return;
    pending = null;
    window.clearTimeout(held.timer);
    held.clear();
    settle(held.frame, held.moving, held.velocity);
  }

  /** Called after each render: the first new order after a drop springs the rows into place. */
  function orderDrawn(order: BotOrder) {
    if (pending && order !== pending.orderAtDrop) flush();
  }

  function hold(
    clear: () => void,
    moving: Element[],
    velocity: number,
    wait: number,
  ) {
    flush();
    pending = {
      frame: capture(),
      moving,
      velocity,
      clear,
      orderAtDrop: hooks.order(),
      timer: window.setTimeout(flush, wait),
    };
  }

  function swallowClick() {
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const done = () => controller.abort();
    window.addEventListener("pointerdown", done, options);
    window.addEventListener(
      "click",
      (event) => {
        if (event.detail) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        done();
      },
      options,
    );
    window.setTimeout(done, SWALLOW_CLICK_MS.rail);
  }

  function down(e: PointerEvent) {
    if (
      gesture ||
      hooks.busy() ||
      e.button !== 0 ||
      e.ctrlKey ||
      e.metaKey ||
      !e.isPrimary ||
      !(e.target instanceof Element)
    )
      return;
    const groupHandle = e.target.closest<HTMLElement>(
      ".rail-group-grip, .rail-group-caption, .rail-group-toggle",
    );
    // On a phone a finger on a group's name scrolls the list; its grip moves it.
    if (
      groupHandle &&
      phone &&
      e.pointerType === "touch" &&
      !groupHandle.matches(".rail-group-grip")
    )
      return;
    const handle =
      groupHandle ??
      e.target.closest<HTMLElement>("[data-grip], .rail-orb") ??
      (e.pointerType !== "touch"
        ? e.target.closest<HTMLElement>(
            phone ? "[data-bot-press]" : "[data-bot-row]",
          )
        : null);
    const found = handle?.closest<HTMLElement>(
      groupHandle ? "[data-sortable][data-group]" : "[data-bot-row]",
    );
    if (!handle || !found || found.parentElement !== root) return;
    const source: HTMLElement = found;
    const isGroup = groupHandle !== null;
    // The grip only sorts; the orb itself can also pair, over the middle of another orb.
    const sortOnly = phone && handle.matches("[data-grip]");
    const key = (isGroup ? source.dataset.group : source.dataset.botRow) ?? "";
    const pointer = e.pointerId;
    const controller = new AbortController();
    const opt = { capture: true, signal: controller.signal };
    const drag = {
      lifted: false,
      cancel: () => finish(null),
    };
    gesture = drag;
    const offset = e.clientY - source.getBoundingClientRect().top;
    const compact = hooks.compact();
    let rect: DOMRect;
    let box: DOMRect;
    let viewport: HTMLElement = root;
    let startScroll = 0;
    let slots: (RailSlot & { el: HTMLElement })[] = [];
    let units: (RailSlot & {
      el: HTMLElement;
      block: HTMLElement[];
      size: number;
    })[] = [];
    let start: (RailSlot & { el: HTMLElement; size?: number }) | undefined;
    let moving: HTMLElement[] = [];
    let endY = 0;
    let limit = 0;
    let exit: HTMLElement | undefined;
    let exitY: { top: number; bottom: number } | undefined;
    let prompt: HTMLElement | undefined;
    let guide: HTMLElement | undefined;
    let vacancy: HTMLElement | undefined;
    let origin = 0;
    let raf = 0;
    let nudged: HTMLElement[] = [];
    let lastY = e.clientY;
    let lastT = e.timeStamp;
    let speed = 0;
    let lastTime = 0;
    type Hit =
      | RailHit
      | { kind: "exit" }
      | { kind: "block"; item: (typeof units)[number]; before: boolean };
    let drop: Hit | null = null;
    let proposed: Hit | null = null;
    let waiting = 0;
    let anchorY = 0;
    const shift = (el: HTMLElement, y: number) => {
      el.style.translate = `0 ${y}px`;
    };

    function lift(): boolean {
      hooks.onLift();
      drag.lifted = true;
      const rows = visible();
      const before = capture();
      for (const row of rows) stop(row);
      rect = root.getBoundingClientRect();
      slots = rows.map((el, i) => {
        const r = el.getBoundingClientRect();
        const group = el.dataset.group;
        return {
          el,
          i,
          y: r.top,
          h: r.height,
          mid: r.top + r.height / 2,
          bottom: r.bottom,
          bot: el.dataset.botRow,
          group,
          section: group ?? el.dataset.section ?? "other",
        };
      });
      start = slots.find((s) => s.el === source);
      if (!start) return false;
      units = slots
        .filter((s) => s.group || s.section === "other")
        .map((head) => {
          const block = head.group
            ? [
                head,
                ...slots.filter((s) => !s.group && s.section === head.group),
              ]
            : [head];
          const last = block.at(-1) ?? head;
          return {
            ...head,
            block: block.map((s) => s.el),
            bottom: last.bottom,
            size: last.bottom - head.y,
          };
        });
      endY = slots.at(-1)?.bottom ?? 0;
      if (isGroup) {
        start = units.find((u) => u.el === source);
        if (!start) return false;
        moving = (start as (typeof units)[number]).block;
        root.setAttribute("data-sorting-groups", "");
        source.style.setProperty("--blockSize", `${start.size}px`);
        for (const el of moving) el.setAttribute("data-carrying", "");
      } else {
        moving = [source];
        const orb = (
          source.querySelector(".rail-orb") ?? source
        ).getBoundingClientRect();
        source.setAttribute("data-lifting", "");
        root.style.setProperty("--carryColor", hooks.colorOf(key));
        const offered =
          start.section !== "other" ? hooks.ungroupTarget() : null;
        if (offered) {
          exit = offered;
          exit.setAttribute("data-offered", "");
          exit.style.setProperty("--carryColor", hooks.colorOf(key));
          const r = exit.getBoundingClientRect();
          exitY = { top: r.top, bottom: r.bottom };
        }
        // This reference stays put while the two neighbours move apart.
        origin = rect.top - root.scrollTop;
        vacancy = document.createElement("span");
        vacancy.className = "rail-vacancy";
        vacancy.setAttribute("aria-hidden", "true");
        vacancy.style.cssText = `left:${Math.round(orb.x - rect.left + orb.width / 2)}px;top:${Math.round(start.mid - origin)}px;width:${Math.round(orb.width)}px`;
        if (!compact) {
          const label = document.createElement("span");
          label.textContent = hooks.nameOf(key);
          vacancy.append(label);
        }
        root.append(vacancy);
        guide = document.createElement("span");
        guide.className = "rail-insertion";
        guide.setAttribute("aria-hidden", "true");
        root.append(guide);
        prompt = document.createElement("div");
        prompt.className = "rail-pair-hint";
        prompt.setAttribute("aria-hidden", "true");
        prompt.textContent = "New group";
        if (compact) document.body.append(prompt);
      }
      root.setAttribute("data-reordering", "");
      viewport = viewportFor(root);
      box = viewport.getBoundingClientRect();
      startScroll = viewport.scrollTop;
      // A phone's short list ends well above the tab bar: the blank below it is the last drop
      // place, down to anything after the list (the hidden Bots).
      limit = phone
        ? (root.nextElementSibling?.getBoundingClientRect().top ??
          Number.POSITIVE_INFINITY)
        : endY + 7;
      // A neighbour caught mid-flight goes on from where it is, not from zero.
      if (!quietMotion())
        for (const s of slots) {
          const dy = (before.get(s.el) ?? s.y) - s.y;
          if (!moving.includes(s.el) && Math.abs(dy) > 1)
            play(
              s.el,
              [{ translate: `0 ${dy}px` }, { translate: "0 0" }],
              145,
              "ease-out",
            );
        }
      try {
        handle?.setPointerCapture(pointer);
      } catch {
        // The pointer is already gone: the next event ends the drag.
      }
      return true;
    }

    const seamFor = (hit: { item: RailSlot; before: boolean }) =>
      hit.item.i + (hit.before ? 0 : 1);
    function same(a: Hit | null, b: Hit | null): boolean {
      if (a?.kind !== b?.kind) return false;
      if (!a || !b) return a === b;
      if (a.kind === "sort" && b.kind === "sort")
        return (
          seamFor(a) === seamFor(b) &&
          a.item.section === b.item.section &&
          a.outside === b.outside
        );
      if (a.kind === "exit") return true;
      return "item" in a && "item" in b && a.item === b.item;
    }

    function consider(next: Hit | null, y: number) {
      const unchanged = same(next, proposed);
      proposed = next;
      // Small changes of aim, across the same seam included, don't restart the preview.
      if (
        unchanged &&
        (isGroup ||
          same(drop, next) ||
          Math.abs(y - anchorY) < AIM_STICKINESS[fit])
      )
        return;
      window.clearTimeout(waiting);
      anchorY = y;
      if (same(drop, next)) return;
      const delay = next ? PREVIEW_DELAY_MS[next.kind] : 0;
      if (!next || !delay) return mark(next);
      if (!isGroup && drop) mark(null);
      waiting = window.setTimeout(() => {
        if (gesture === drag && root.isConnected && source?.isConnected)
          mark(proposed);
      }, delay);
    }

    function showBlock(next: Hit | null) {
      if (!start) return;
      const target = next && next.kind === "block" ? next.item : undefined;
      const size = (start.size ?? 0) + (phone ? 6 : 8);
      for (const row of slots) {
        if (moving.includes(row.el)) continue;
        let delta = 0;
        if (
          target &&
          next?.kind === "block" &&
          next.before &&
          row.i >= target.i &&
          row.i < start.i
        )
          delta = size;
        else if (
          target &&
          next?.kind === "block" &&
          !next.before &&
          row.i > start.i &&
          row.y < target.bottom
        )
          delta = -size;
        shift(row.el, delta);
      }
    }

    function gapCenter(hit: {
      item: RailSlot;
      before: boolean;
      outside?: boolean;
    }): number {
      const seam = seamFor(hit);
      const above = slots[seam - 1];
      const below = slots[seam];
      if (hit.outside) return endY - (start?.h ?? 0) / 2 + 6;
      if (above && below) return (above.bottom + below.y) / 2;
      return (below ?? above)?.mid ?? 0;
    }

    function openGap(hit: {
      item: RailSlot;
      before: boolean;
      outside?: boolean;
    }) {
      if (!start || !guide || !vacancy) return;
      const seam = seamFor(hit);
      const end = !seam || seam === slots.length;
      const first = slots[0];
      const line = hit.outside
        ? endY - start.h + 8
        : end
          ? seam
            ? endY - 3
            : (first?.y ?? 0) + 3
          : gapCenter(hit);
      guide.style.translate = `0 ${Math.round(line - origin - 1)}px`;
      // A little room from each neighbour leaves the incoming orb a clean landing.
      for (const dir of [-1, 1]) {
        const spread = end ? start.h * (phone ? 1 : 0.76) : GAP[fit];
        const count = end ? Number.POSITIVE_INFINITY : 3;
        for (let k = 0; k < count; k++) {
          const neighbour = slots[dir === 1 ? seam + k : seam - k - 1];
          if (!neighbour || neighbour === start) break;
          const distance = end ? spread : spread * (GAP.falloff[k] ?? 0);
          if (!k && !neighbour.group)
            neighbour.el.dataset.nudge = dir === 1 ? "down" : "up";
          shift(neighbour.el, dir * distance);
          nudged.push(neighbour.el);
        }
      }
      vacancy.toggleAttribute("data-covered", end);
    }

    function mark(next: Hit | null) {
      if (same(drop, next)) return;
      const old = drop && "item" in drop ? drop.item : undefined;
      if (old) {
        const el = (old as RailSlot & { el: HTMLElement }).el;
        el.removeAttribute("data-pair-target");
        el.removeAttribute("data-drop-group");
      }
      for (const row of nudged) {
        row.removeAttribute("data-nudge");
        row.style.removeProperty("translate");
      }
      nudged = [];
      drop = next;
      if (isGroup) return showBlock(next);
      if (!source) return;
      vacancy?.removeAttribute("data-covered");
      const pair = drop?.kind === "pair";
      const leave = drop?.kind === "exit";
      source.toggleAttribute("data-paired", pair);
      source.toggleAttribute("data-leaving", leave);
      source.toggleAttribute("data-placing", next?.kind === "sort");
      exit?.toggleAttribute("data-over", leave);
      prompt?.toggleAttribute("data-on", pair);
      guide?.toggleAttribute("data-show", next?.kind === "sort");
      if (!next || next.kind === "exit" || next.kind === "block") return;
      const el = (next.item as RailSlot & { el: HTMLElement }).el;
      if (next.kind === "pair") {
        el.setAttribute("data-pair-target", "");
        if (compact && prompt)
          prompt.style.transform = `translate3d(${Math.round(rect.right + 6)}px,${Math.round(next.item.mid - (viewport.scrollTop - startScroll))}px,0) translateY(-50%)`;
        hooks.announce(
          `Group ${hooks.nameOf(key)} with ${hooks.nameOf(next.item.bot ?? "")}`,
        );
      } else if (next.kind === "join") el.setAttribute("data-drop-group", "");
      else openGap(next);
    }

    function dragGroup(y: number, valid: boolean) {
      if (!start) return;
      const s = start;
      // Whole blocks swap on their resting places: a heading and its Bots travel as one.
      const dy = y - offset - s.y;
      const travel = clamp((slots[0]?.y ?? 0) - s.y, endY - s.bottom, dy);
      const near = (u: (typeof units)[number]) => Math.min(72, u.size * 0.5);
      const target =
        travel < 0
          ? units.find((u) => u.i < s.i && s.y + travel <= u.bottom - near(u))
          : units.findLast(
              (u) => u.i > s.i && s.bottom + travel >= u.y + near(u),
            );
      consider(
        valid && target
          ? { kind: "block", item: target, before: target.i < s.i }
          : null,
        travel,
      );
      for (const el of moving) shift(el, travel);
    }

    function track(event: PointerEvent) {
      if (gesture !== drag || event.pointerId !== pointer) return;
      if (!source?.isConnected || !root.isConnected) return finish(null);
      const x = event.clientX;
      const screenY = event.clientY;
      if (!drag.lifted) {
        const travel = Math.hypot(x - e.clientX, screenY - e.clientY);
        if (
          travel < (e.pointerType === "touch" ? LIFT.railTouch : LIFT.railMouse)
        )
          return;
        if (!lift()) return finish(null);
      }
      if (!start) return;
      if (event.timeStamp > lastT) {
        const delta = event.timeStamp - lastT;
        speed = delta > 85 ? 0 : ((screenY - lastY) * 1000) / delta;
        lastT = event.timeStamp;
        lastY = screenY;
      }
      const scroll = viewport.scrollTop - startScroll;
      const y = screenY + scroll;
      const inside = x >= rect.left - 8 && x <= rect.right + 8;
      const onExit =
        exitY !== undefined &&
        inside &&
        screenY >= exitY.top - 3 &&
        screenY <= exitY.bottom + 6;
      const first = slots[0] as RailSlot;
      const valid =
        inside &&
        screenY >= box.top - 6 &&
        screenY <= box.bottom + (phone ? 0 : 6) &&
        y >= first.y - 7 &&
        y <= limit;
      if (isGroup) dragGroup(y, valid);
      else {
        const next: Hit | null = onExit
          ? { kind: "exit" }
          : valid
            ? (railLocate(slots, start, y, {
                phone,
                sortOnly,
                paired: drop?.kind === "pair" ? drop.item : undefined,
                endY,
              }) ?? null)
            : null;
        consider(next, y);
        // Follow the hand; only a settled orb is eased onto the other orb.
        const align = clamp(0, 1, Math.abs(y - e.clientY) / 24);
        const center = clamp(
          first.mid,
          endY - start.h / 2,
          y + (start.h / 2 - offset) * (1 - align),
        );
        shift(source, center - start.mid);
        if (next?.kind === "pair" || next?.kind === "sort") {
          const seat = next.kind === "pair" ? next.item.mid : gapCenter(next);
          source.style.setProperty("--seatY", `${seat - center}px`);
        }
      }
      if (event.type !== "pointermove" || !inside || onExit) return;
      const now = performance.now();
      const dt = lastTime ? clamp(1, 34, now - lastTime) : 16;
      lastTime = now;
      const step = railEdgeScroll(screenY, box, dt, phone);
      if (!step) return;
      // A phone lets the list's bottom padding scroll into reach on a short screen.
      const maxY = phone ? Math.min(limit, endY + 14) : endY;
      const amount =
        step > 0
          ? Math.min(step, maxY - scroll - box.bottom)
          : Math.max(step, first.y - scroll - box.top);
      if (Math.sign(amount) === Math.sign(step) && Math.abs(amount) > 0.4) {
        // One frame with the pointer: WebKit can round a fractional step to a stop.
        const old = viewport.scrollTop;
        viewport.scrollTop +=
          Math.sign(amount) * Math.max(1, Math.round(Math.abs(amount)));
        if (old !== viewport.scrollTop)
          raf = requestAnimationFrame(() => track(event));
      }
    }

    function clear() {
      mark(null);
      for (const el of [prompt, guide, vacancy]) el?.remove();
      exit?.removeAttribute("data-offered");
      exit?.removeAttribute("data-over");
      exit?.style.removeProperty("--carryColor");
      root.removeAttribute("data-reordering");
      root.removeAttribute("data-sorting-groups");
      root.removeAttribute("data-naming");
      root.style.removeProperty("--carryColor");
      source?.removeAttribute("data-lifting");
      source?.removeAttribute("data-paired");
      source?.style.removeProperty("--seatY");
      source?.style.removeProperty("--blockSize");
      for (const s of slots) {
        s.el.removeAttribute("data-carrying");
        s.el.style.removeProperty("translate");
      }
    }

    function finish(event: PointerEvent | null) {
      if (gesture !== drag) return;
      if (event?.type === "pointerup") track(event);
      if (gesture !== drag) return;
      window.clearTimeout(waiting);
      gesture = null;
      controller.abort();
      cancelAnimationFrame(raf);
      if (handle?.hasPointerCapture(pointer))
        try {
          handle.releasePointerCapture(pointer);
        } catch {
          // Already released.
        }
      if (!drag.lifted) return;
      swallowClick();
      const hit =
        event?.type === "pointerup" && root.isConnected ? proposed : null;
      const velocity = hit ? speed : 0;
      if (hit?.kind === "pair" && source && start) {
        // The two orbs stay together while the group is named.
        let saved = false;
        mark(hit);
        prompt?.remove();
        root.setAttribute("data-naming", "");
        source.style.removeProperty("--seatY");
        source.style.translate = `0 ${hit.item.mid - start.mid}px`;
        hooks.onEnd();
        hooks.onPair(hit.item.bot ?? "", key, {
          commit() {
            saved = true;
            hold(clear, moving, 0, 10_000);
          },
          close() {
            // Made, then refused: the rows go back where they were.
            if (saved) return flush();
            const frame = capture();
            clear();
            settle(frame, moving);
          },
        });
        return;
      }
      if (hit && start) {
        if (isGroup && hit.kind === "block") {
          const over: TopUnit = hit.item.group
            ? { kind: "group", id: hit.item.group }
            : { kind: "bot", id: hit.item.bot ?? "" };
          hold(clear, moving, velocity, 1000);
          hooks.onGroupDrop(key, over, hit.before);
        } else if (!isGroup && hit.kind !== "block") {
          const railDrop: RailDrop =
            hit.kind === "exit"
              ? { kind: "exit" }
              : hit.kind === "join"
                ? { kind: "join", group: hit.group }
                : hit.kind === "sort"
                  ? {
                      kind: "sort",
                      target: hit.item.bot ?? "",
                      before: hit.before,
                      outside: hit.outside,
                    }
                  : { kind: "exit" };
          hold(clear, moving, velocity, 1000);
          hooks.onDrop(key, railDrop);
        }
      } else {
        const frame = capture();
        clear();
        settle(frame, moving);
      }
      hooks.onEnd();
    }

    function move(ev: PointerEvent) {
      if (ev.pointerId !== pointer) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => track(ev));
    }
    function end(ev: PointerEvent) {
      if (
        ev.pointerId === pointer &&
        (ev.type !== "lostpointercapture" || ev.target === handle)
      )
        finish(ev);
    }
    const cancel = () => finish(null);
    window.addEventListener("pointermove", move, opt);
    for (const type of [
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ] as const)
      window.addEventListener(type, end, opt);
    for (const type of ["blur", "resize", "pagehide"] as const)
      window.addEventListener(type, cancel, { signal: controller.signal });
    document.addEventListener("visibilitychange", cancel, opt);
    window.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key !== "Escape" && ev.key !== "Tab") return;
        if (ev.key === "Escape" && drag.lifted) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
        cancel();
      },
      opt,
    );
  }

  root.addEventListener("pointerdown", down);
  return {
    /** Whether a Bot or group is being carried. */
    active: () => gesture?.lifted === true,
    orderDrawn,
    /** Put the rows back now: the request failed, or the rail was left. */
    flush,
    capture,
    settle,
    dispose() {
      root.removeEventListener("pointerdown", down);
      gesture?.cancel();
      flush();
    },
  };
}

export type RailDrag = ReturnType<typeof createRailDrag>;
