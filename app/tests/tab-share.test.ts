import { afterEach, expect, test } from "bun:test";
import {
  countTabs,
  hiddenRead,
  hiddenReads,
  type Locks,
  READS_ACROSS_TABS,
  readsForThisTab,
  shareOf,
  type Visibility,
} from "@/lib/tab-share";

/**
 * HOW THE TABS SPLIT ONE READ BUDGET (lib/tab-share.ts): the rule, against every mix of tabs a person
 * has open, and how a tab counts the others through the Web Locks API, lets its lock go for the
 * back/forward cache, and takes turns with the other hidden tabs.
 *
 * The lock manager here keeps the Web Locks API's rules (the WHATWG Web Locks standard): a name is
 * held by one at a time and the rest wait in order; `ifAvailable` answers `null` at once when it is
 * held; a lock is held until the promise its callback returned settles; `query()` lists what is held.
 */

/** A lock manager with the Web Locks API's rules, for several tabs of one browser. */
function lockManager() {
  const held = new Map<string, true>();
  const waiting = new Map<string, (() => void)[]>();
  const release = (name: string) => {
    held.delete(name);
    const next = waiting.get(name)?.shift();
    next?.();
  };
  const locks: Locks = {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const grant = () => {
          held.set(name, true);
          Promise.resolve()
            .then(() => callback({ name, mode: "exclusive" }))
            .then(resolve, reject)
            .finally(() => release(name));
        };
        if (!held.has(name)) return grant();
        if (options.ifAvailable) {
          Promise.resolve()
            .then(() => callback(null))
            .then(resolve, reject);
          return;
        }
        if (options.signal?.aborted)
          return reject(new DOMException("Aborted", "AbortError"));
        const queue = waiting.get(name) ?? [];
        queue.push(grant);
        waiting.set(name, queue);
        options.signal?.addEventListener("abort", () => {
          const at = queue.indexOf(grant);
          if (at < 0) return;
          queue.splice(at, 1);
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    },
    async query() {
      return { held: [...held.keys()].map((name) => ({ name })) };
    },
  };
  return { locks, held };
}

/** Another tab, as this one sees it: a lock held in its name until it closes. */
function otherTab(locks: Locks, as: Visibility) {
  let close: () => void = () => {};
  void locks.request(
    `openbot-tab:other-${Math.random()}|${as}`,
    {},
    () =>
      new Promise<void>((resolve) => {
        close = resolve;
      }),
  );
  return () => close();
}

/** A page: its locks, whether it is shown, its tabs' channel and its events. */
function page(locks: Locks) {
  const events = new EventTarget();
  let visibility: Visibility = "visible";
  return {
    page: {
      locks,
      visibility: () => visibility,
      on: (
        event: "pagehide" | "pageshow" | "visibilitychange",
        listen: (event: Event) => void,
      ) => events.addEventListener(event, listen),
    },
    show(as: Visibility) {
      visibility = as;
      events.dispatchEvent(new Event("visibilitychange"));
    },
    leave() {
      events.dispatchEvent(new Event("pagehide"));
    },
    comeBack() {
      events.dispatchEvent(
        Object.assign(new Event("pageshow"), { persisted: true }),
      );
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

test("the shares: the tab in use gets most, hidden tabs never none, and the total stays in budget", () => {
  expect(shareOf({ visible: 1, hidden: 0, mine: "visible" })).toBe(8);
  expect(shareOf({ visible: 1, hidden: 2, mine: "visible" })).toBe(6);
  expect(shareOf({ visible: 1, hidden: 7, mine: "visible" })).toBe(6);
  expect(shareOf({ visible: 2, hidden: 0, mine: "visible" })).toBe(4);
  for (let visible = 0; visible <= 6; visible += 1)
    for (let hidden = 0; hidden <= 12; hidden += 1) {
      if (visible + hidden === 0) continue;
      const tabs = { visible, hidden };
      const seen = visible > 0 ? shareOf({ ...tabs, mine: "visible" }) : 0;
      const unseen = hidden > 0 ? hiddenReads({ ...tabs, mine: "hidden" }) : 0;
      // Hidden tabs hold their few together, and never none.
      if (hidden > 0) expect(unseen).toBeGreaterThanOrEqual(1);
      // A visible tab has at least 2.
      if (visible > 0) expect(seen).toBeGreaterThanOrEqual(2);
      const total = seen * visible + unseen;
      // Up to three visible windows, all tabs together stay within the budget.
      if (visible <= 3) expect(total).toBeLessThanOrEqual(READS_ACROSS_TABS);
      // Past that, each visible tab still has 2 and the hidden ones 1: inside the server's 12 to five.
      if (visible <= 5) expect(total).toBeLessThanOrEqual(11);
    }
});

test("a tab counts the others by their locks, and its share follows them as they open and close", async () => {
  const { locks } = lockManager();
  const closeA = otherTab(locks, "hidden");
  const closeB = otherTab(locks, "hidden");
  const tab = page(locks);
  stop = countTabs(tab.page);
  await settle();
  expect(readsForThisTab()).toBe(6);

  closeA();
  closeB();
  await settle();
  // The others closed without a word (a crash): the next count lets them go.
  tab.show("visible");
  await settle();
  expect(readsForThisTab()).toBe(8);
});

test("a tab going hidden gives its share back, under a lock named for it", async () => {
  const { locks, held } = lockManager();
  otherTab(locks, "visible");
  const tab = page(locks);
  stop = countTabs(tab.page);
  await settle();
  expect(readsForThisTab()).toBe(4);

  tab.show("hidden");
  await settle();
  expect(readsForThisTab()).toBe(1);
  // One lock for this tab, now named hidden.
  const mine = [...held.keys()].filter((name) => !name.includes("other-"));
  expect(mine).toHaveLength(1);
  expect(mine[0]?.endsWith("|hidden")).toBe(true);
});

test("a page leaving lets its lock go, so the back/forward cache can keep it, and takes it back on return", async () => {
  const { locks, held } = lockManager();
  const tab = page(locks);
  stop = countTabs(tab.page);
  await settle();
  const mine = () =>
    [...held.keys()].filter((name) => name.startsWith("openbot-tab:"));
  expect(mine()).toHaveLength(1);

  // Chrome keeps no page in the back/forward cache that still holds a lock on `pagehide`.
  tab.leave();
  await settle();
  expect(mine()).toHaveLength(0);

  tab.comeBack();
  await settle();
  expect(mine()).toHaveLength(1);
});

test("hidden tabs take turns on their few places, and each read goes out in its turn", async () => {
  const { locks } = lockManager();
  otherTab(locks, "visible");
  otherTab(locks, "hidden");
  const tab = page(locks);
  tab.show("hidden");
  stop = countTabs(tab.page);
  await settle();
  // One visible, two hidden: the hidden ones share 2.
  expect(readsForThisTab()).toBe(2);

  let inFlight = 0;
  let most = 0;
  const answers: (() => void)[] = [];
  const read = () =>
    hiddenRead(
      () =>
        new Promise<void>((resolve) => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          answers.push(() => {
            inFlight -= 1;
            resolve();
          });
        }),
    );
  const reads = [read(), read(), read()];
  await settle();
  expect(inFlight).toBe(2);
  while (answers.length > 0) {
    answers.shift()?.();
    await settle();
  }
  await Promise.all(reads);
  expect(most).toBe(2);
});
