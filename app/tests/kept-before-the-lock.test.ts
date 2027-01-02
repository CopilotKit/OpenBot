import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { localStore } from "@openbot/shared/browser-storage";
import {
  forgetFirstMessage,
  forgetSendingHere,
  forgetUnsent,
  handBackUnsent,
  keepFirstMessage,
  keepUnsent,
} from "@/components/channels/composer/kept-first-message";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { forgetLeaving, pageLeaving } from "@/lib/cancelled-reads";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A SENT MESSAGE IS IN THE BROWSER'S STORAGE FROM THE MOMENT IT IS SENT, AT EVERY STEP OF A HOME
 * HAND-OFF.
 *
 * Found on staging: sent from Home, the page reloaded as the address became the conversation's, the
 * message was gone in Chromium. What the browser keeps of a sent message was written only once the
 * page held its Web Lock, and a lock is granted a moment later, as a task of its own (the Web Locks
 * spec, 3.3: the request's callback runs once the lock manager grants it); and Home's copy, kept
 * before the message had an id, was deleted before the copy under its id was written. A page that
 * goes in either moment leaves nothing behind. A page going is everything it held in memory going;
 * storage is what is left, so each step reads storage at once, before anything the page awaits.
 *
 * The browser's Web Locks, as the spec has them for one page: exclusive, granted in the order asked,
 * each callback run in a later task, held until the callback's promise settles; `ifAvailable` answers
 * null at once when the name is held or asked for; `query` lists what is held and what waits.
 * happy-dom has none (`navigator.locks` is null).
 */

type Asked = {
  name: string;
  callback: (lock: Lock | null) => unknown;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

function webLocks() {
  const held = new Set<string>();
  const waiting: Asked[] = [];
  const grant = () => {
    for (const asked of [...waiting]) {
      if (held.has(asked.name)) continue;
      waiting.splice(waiting.indexOf(asked), 1);
      held.add(asked.name);
      setImmediate(async () => {
        try {
          asked.resolve(
            await asked.callback({
              name: asked.name,
              mode: "exclusive",
            } as Lock),
          );
        } catch (error) {
          asked.reject(error);
        } finally {
          held.delete(asked.name);
          grant();
        }
      });
    }
  };
  return {
    request(
      name: string,
      optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
      maybeCallback?: (lock: Lock | null) => unknown,
    ) {
      const options =
        typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
      const callback =
        typeof optionsOrCallback === "function"
          ? optionsOrCallback
          : maybeCallback;
      if (!callback) throw new TypeError("No callback");
      return new Promise((resolve, reject) => {
        if (
          options.ifAvailable &&
          (held.has(name) || waiting.some((asked) => asked.name === name))
        ) {
          setImmediate(async () => {
            try {
              resolve(await callback(null));
            } catch (error) {
              reject(error);
            }
          });
          return;
        }
        waiting.push({ name, callback, resolve, reject });
        grant();
      });
    },
    async query() {
      return {
        held: [...held].map((name) => ({ name, mode: "exclusive" })),
        pending: waiting.map(({ name }) => ({ name, mode: "exclusive" })),
      };
    },
  };
}

const WORDS = "Outline the launch plan.";
const CONVERSATION = "launch-conversation";

/** Every kept copy in the browser's storage that holds `words`. */
const keptWith = (words: string) => {
  const store = localStore();
  return Array.from({ length: store.length }, (_, index) => store.key(index))
    .filter((key): key is string => key !== null)
    .filter((key) => (store.getItem(key) ?? "").includes(words));
};

/** The page's own tasks run: every lock it asked for is granted. */
const granted = async () => {
  for (let task = 0; task < 10; task++)
    await new Promise((resolve) => setImmediate(resolve));
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "https://localhost/" });
  Object.defineProperty(navigator, "locks", {
    value: webLocks(),
    configurable: true,
  });
});

// Signed in for each test: an answer nobody watches is let go.
beforeEach(() => {
  setCurrentOrganization("default");
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "sam",
    name: "Sam Lee",
    email: "sam@example.com",
  } as AuthenticatedUser);
});

afterEach(async () => {
  forgetLeaving();
  forgetUnsent(CONVERSATION);
  await granted();
  forgetSendingHere();
  localStore().clear();
});

afterAll(() => {
  queryClient.clear();
  GlobalRegistrator.unregister();
});

test("a message sent from Home is kept from the moment it is sent, and under its id the moment the box sends it", async () => {
  // Home hands it to the conversation, before it has an id (`sendOnOpen`).
  keepUnsent(CONVERSATION, WORDS);
  // at once: a page gone now, before its lock is granted, leaves the words.
  expect(keptWith(WORDS)).toHaveLength(1);

  await granted();
  // The box sends it, under its id: the copy under the id takes the place of Home's.
  keepUnsent(CONVERSATION, WORDS, [], "message-1");
  // at once: never a moment with neither.
  expect(keptWith(WORDS)).toHaveLength(1);
  expect(keptWith(WORDS)[0]).toContain(encodeURIComponent("message-1"));

  await granted();
  expect(keptWith(WORDS)).toHaveLength(1);
  // The server has it: gone.
  forgetUnsent(CONVERSATION);
  expect(keptWith(WORDS)).toHaveLength(0);
});

test("the box sending before Home's copy holds its lock still keeps the message throughout", () => {
  keepUnsent(CONVERSATION, WORDS);
  keepUnsent(CONVERSATION, WORDS, [], "message-1");
  // at once: both asked in the same moment; the copy under the id is there.
  expect(keptWith(WORDS)).toHaveLength(1);
});

/*
 * FOUND ON STAGING (1.5, build 323), WebKit: a message sent from Home and reloaded a moment later
 * was deleted by the page being reloaded. The reload stopped its requests, WebKit rejected them in
 * that page's script after `pagehide`, and its send took that for a failure of its own: it handed
 * the message back to a box never drawn again, or took it for queued, and let the copy go. So a page
 * that is going lets go of nothing it keeps; the next page decides on it from the thread.
 */
test("a page that is going keeps every copy, whatever its send makes of its stopped requests", async () => {
  keepUnsent(CONVERSATION, WORDS, [], "message-1");
  keepFirstMessage("first-conversation", "Plan the offsite.");
  await granted();
  // Listening for the page going, as the page is from its first read on.
  expect(pageLeaving()).toBe(false);
  window.dispatchEvent(new Event("pagehide"));
  // Its send fails as its requests are stopped: handed back, then let go as queued.
  handBackUnsent(CONVERSATION);
  forgetUnsent(CONVERSATION);
  forgetFirstMessage("first-conversation");
  // Still on its way, under its id, for the next page: never handed back to a box nobody sees.
  const kept = keptWith(WORDS);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toContain(encodeURIComponent("unsent:"));
  expect(keptWith("Plan the offsite.")).toHaveLength(1);
  // Kept after all (the back-forward cache brought it back): the page lets go as before.
  window.dispatchEvent(new Event("pageshow"));
  forgetUnsent(CONVERSATION);
  forgetFirstMessage("first-conversation");
  expect(keptWith(WORDS)).toHaveLength(0);
  expect(keptWith("Plan the offsite.")).toHaveLength(0);
});

/*
 * The leaving check listens on the page there is, whichever page was listened on before: a test file
 * run after another in one process has a page of its own, put on the same global object, and the
 * test above failed there as its page's `pagehide` reached only the earlier page's listener.
 */
test("a page made after another was listened on hears its own going", () => {
  expect(pageLeaving()).toBe(false);
  GlobalRegistrator.unregister();
  GlobalRegistrator.register({ url: "https://localhost/" });
  Object.defineProperty(navigator, "locks", {
    value: webLocks(),
    configurable: true,
  });
  expect(pageLeaving()).toBe(false);
  window.dispatchEvent(new Event("pagehide"));
  expect(pageLeaving()).toBe(true);
});

test("a new conversation's first message is kept from the moment its conversation exists", async () => {
  keepFirstMessage(CONVERSATION, WORDS);
  // at once: before the page's lock is granted.
  expect(keptWith(WORDS)).toHaveLength(1);
  await granted();
  expect(keptWith(WORDS)).toHaveLength(1);
});
