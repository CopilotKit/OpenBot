import type { Attachment } from "@copilotkit/react-core/v2";
import { localStore, sessionStore } from "@openbot/shared/browser-storage";
import { equalJitter } from "@openbot/shared/retry-wait";
import {
  mergeAdjacentTextSegments,
  segmentsToPlainText,
} from "prompt-area/helpers";
import { pageLeaving } from "@/lib/cancelled-reads";
import { keptByThePage } from "@/lib/page-memory";
import { personalMemory } from "@/lib/personal-memory";
import { wordsToSegments } from "./draft";
import {
  keptTooLong,
  readSavedDraft,
  readTabDraft,
  type SavedDraft,
  savedDraftKey,
  sweepWithDrafts,
  toSavedStagedFile,
  writeSavedDraft,
  writeTabDraft,
} from "./saved-draft";

/**
 * A NEW CONVERSATION'S FIRST MESSAGE, KEPT IN THIS BROWSER UNTIL THE SERVER HAS IT.
 *
 * A conversation started from home, a new conversation or a suggestion opens with its first message
 * already showing, and the page sends it a moment later (`ChannelChat`). A page closed, reloaded or
 * killed in that moment never sent it: the conversation was made, and opened again empty, with the
 * words gone. So the message is kept here from the moment its conversation exists until the server
 * has started the run that answers it. Opened again after a page that never got that far, the
 * conversation reads its thread, and only if the server never got the message does it put the words
 * and files back in its message box (`putBackFirstMessage`), for the person to send. They are never
 * sent again by themselves.
 *
 * Kept as a saved draft of its own (`saved-draft.ts`), under the person and the organization, so it
 * is somebody's, and is forgotten after as long as any draft. Held by the page sending it while that
 * page is open, so another tab never takes it (below).
 */

/** Where a conversation's kept first message is, beside its own draft. */
function keptKey(channelId: string): string | undefined {
  return savedDraftKey(`first:${channelId}`);
}

/** The conversation's own draft: what its message box reads as it opens. */
function draftKeyOf(channelId: string): string | undefined {
  return savedDraftKey(`conversation:${channelId}`);
}

/**
 * The conversations whose first message this page is sending itself. Never put back here: this
 * page holds the message, and its own send decides what becomes of it.
 */
const sendingHere = new Set<string>();

/*
 * A KEPT COPY IS THE PAGE'S THAT SENT IT, FOR AS LONG AS THAT PAGE IS OPEN.
 *
 * Kept where every tab of this browser reads it (`localStorage`), a copy outlives its tab: closed,
 * reloaded or killed before the server had the message, the next page to open the conversation puts
 * it back. But a second tab open on the same conversation reads the same copy while the first is
 * still sending it, and must never say it wasn't sent, nor take it. So the page that keeps a copy
 * holds a Web Lock named for it (navigator.locks, in every browser since March 2022: Chrome 69,
 * Safari 15.4, Firefox 96) from the moment the copy is written until the server has the message, and
 * the browser lets go of it when the page goes (the Web Locks spec, 2.6: a document's locks are
 * released as it unloads). Another page takes a copy only while holding its lock, and deletes it
 * there, so a copy is put back once, by one page, and never while its own page still has it. A page
 * that finds the lock held waits for it: given the lock, it finds the copy gone (the server took
 * the message) or the page that held it gone, and reads the thread again before it decides.
 *
 * THE COPY IS WRITTEN AT ONCE, IN THE SAME MOMENT AS THE SEND, AND THE LOCK ASKED FOR AFTER IT. The
 * lock is granted a moment later, as a task of its own (the Web Locks spec, 3.3: the request's
 * callback runs once the lock manager grants it), and a page busy drawing the conversation it just
 * opened runs it later still. Written only once the lock was held, a copy was never written at all
 * by a page reloaded in that moment: a message sent from Home and reloaded as the address became the
 * conversation's was gone, in Chromium (found on staging). So a page that takes a copy checks, once
 * it holds the lock, that no page is still waiting for it (`LockManager.query`, its `pending`): one
 * is the page that wrote the copy, open and about to hold it, and the taking page waits behind it as
 * behind a page that holds it. A page that goes takes its lock and its waiting request with it (the
 * spec, 2.6: a document's locks and requests are released as it unloads, for a reload as for a
 * closed tab).
 *
 * Without Web Locks (none in the browser, or a page that isn't secure) nothing is held: each kind of
 * copy then keeps to where it was kept before (`keptWhere`).
 *
 * A PAGE THAT IS GOING NEVER LETS GO OF A KEPT COPY, NOR DECIDES ON ONE. Leaving a page (a reload, a
 * closed tab) stops every request it still has out, and the browser rejects each one in the page's
 * own script while the page is going: WebKit after `pagehide`, and even after the next page has
 * begun to load (`pageLeaving`, lib/cancelled-reads.ts). The send waiting on those requests then took
 * their failure for its own: it handed the message back to a box that was never drawn again, or let
 * it go as sent, and deleted the copy it had kept for exactly this moment. The next page found
 * nothing. Found on staging in WebKit, 1 January 2027: a message sent from Home and reloaded a moment
 * later was gone in 5 reloads of 6, each time deleted by the page being reloaded, after it was
 * hidden. So from the moment the page may be leaving (`beforeunload`, then `pagehide`) every copy
 * stays as it is, and the next page decides on it from the thread, as it decides on a copy whose
 * page was killed. A page kept after all (the back-forward cache's `pageshow`) is itself again.
 */

/** Whether this page is going, or may be: nothing it keeps is let go or decided on now. */
function going(): boolean {
  return pageLeaving();
}

/** The browser's Web Locks, where it has them. */
function webLocks(): LockManager | undefined {
  try {
    return typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `write` the copy the lock `name` guards, at once, and hold that lock for this page from the moment
 * it is granted. Answers the letting go, which also gives up a lock not yet granted.
 */
function holdWhileHere(name: string, write: () => void): () => void {
  const locks = webLocks();
  let over = false;
  let letGo = () => {
    over = true;
  };
  write();
  if (!locks) return () => letGo();
  void locks
    .request(name, () => {
      if (over) return;
      return new Promise<void>((resolve) => {
        letGo = () => {
          over = true;
          resolve();
        };
      });
    })
    .catch(() => {
      /* Refused (a page that isn't secure): the message is kept as long as the page. */
    });
  return () => letGo();
}

/**
 * `work` on the copy named `name` once no open page holds it, holding it meanwhile so no other page
 * takes it too. At once when no page holds it. Otherwise once the page that does lets go: its
 * message reached the server (and the copy is gone), or the page went (a browser lets go of a closed
 * tab's locks a moment after it closes, WebKit later than Chromium), and `waited` says the thread
 * read before is older than that. A page still waiting for the lock counts as holding it: the page
 * that wrote the copy, not yet granted it. Null when it can't be held (Web Locks refused).
 */
async function whenNoPageHolds<T>(
  name: string,
  work: (waited: boolean) => Promise<T>,
): Promise<T | null> {
  const locks = webLocks();
  if (!locks) return work(false);
  try {
    const atOnce = await locks.request(
      name,
      { ifAvailable: true },
      async (lock) =>
        lock && !(await askedFor(locks, name))
          ? { done: await work(false) }
          : null,
    );
    if (atOnce) return atOnce.done;
    // Behind the page that holds it, or waits for it: granted once it lets go, or goes.
    return await locks.request(name, () => work(true));
  } catch {
    return null;
  }
}

/** Whether a page is waiting for the lock `name`: one that wrote its copy and is about to hold it. */
async function askedFor(locks: LockManager, name: string): Promise<boolean> {
  try {
    const { pending = [] } = await locks.query();
    return pending.some((request) => request.name === name);
  } catch {
    // Can't be told: waited for, as if one were, since the copy may be a live page's.
    return true;
  }
}

/** A thread as a page read it: each message's id and who said it; null when it couldn't be read. */
export type ThreadRead = () => Promise<
  readonly { id: string; role: string }[] | null
>;

/**
 * Whether the server has the message `id`, asked of it alone, for one not in the page of the thread
 * read: a kept copy can outlive a page's worth of newer messages (a conversation carried on from a
 * phone). True when it has shown it has it, false when it has shown it never did. "unproven" when
 * its answer is final and proves neither (a server from before `after`, a shared conversation): as
 * where there is nothing to ask. Null when it couldn't be asked now (any answer short of proof: an
 * expired sign-in, a refusal, a server that broke, no answer): the copy stays for the next page to
 * ask again. Given only where the page read is not the whole conversation.
 */
export type AskServer = (id: string) => Promise<boolean | "unproven" | null>;

/** The first messages this page keeps, and the letting go of each. */
const firstHeldHere = new Map<string, () => void>();

/** Keep a new conversation's first message until the server has it. Answers whether it is kept. */
export function keepFirstMessage(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
): boolean {
  sendingHere.add(channelId);
  const key = keptKey(channelId);
  if (!key) return false;
  const now = Date.now();
  const draft: SavedDraft = {
    // A Bot tagged by id comes back as its chip (`wordsToSegments`).
    segments: wordsToSegments(text),
    staged: attachments.flatMap((attachment) => {
      const file = toSavedStagedFile(attachment, now);
      return file ? [file] : [];
    }),
    heldFiles: 0,
    savedAt: now,
  };
  firstHeldHere.get(channelId)?.();
  let saved = false;
  firstHeldHere.set(
    channelId,
    holdWhileHere(key, () => {
      saved = writeSavedDraft(key, draft);
    }),
  );
  return saved;
}

/** The server has the first message, or its words are kept elsewhere: nothing is left to put back. */
export function forgetFirstMessage(channelId: string): void {
  // A page going keeps it: the next page reads the thread and lets it go there.
  if (going()) return;
  const key = keptKey(channelId);
  if (key) writeSavedDraft(key, undefined);
  // Gone before the lock is, so a page waiting on it finds nothing.
  firstHeldHere.get(channelId)?.();
  firstHeldHere.delete(channelId);
}

/** `words` are kept elsewhere now: the first message's own copy goes, if those are its words. */
function firstKeptElsewhere(channelId: string, words: string): void {
  const key = keptKey(channelId);
  const first = key ? readSavedDraft(key) : undefined;
  if (first && wordsKept(first) === words) forgetFirstMessage(channelId);
}

/**
 * Save `message` at the start of the box kept at `draftKey`, a line apart from anything typed there.
 * False when the browser refused it: the box holds what it did.
 */
function saveAhead(draftKey: string, message: SavedDraft): boolean {
  const typed = readSavedDraft(draftKey);
  return writeSavedDraft(
    draftKey,
    typed
      ? {
          ...typed,
          segments: [
            ...message.segments,
            ...(typed.segments.length > 0
              ? [{ type: "text" as const, text: "\n\n" }, ...typed.segments]
              : []),
          ],
          staged: [...message.staged, ...typed.staged],
          savedAt: Date.now(),
        }
      : { ...message, savedAt: Date.now() },
  );
}

/**
 * Settle a first message an earlier page kept, once the conversation's thread has been read.
 * `delivered`: the thread shows the server got it (a message of the person's, or a run), and the
 * kept copy is let go. Otherwise it is put back in the conversation's own draft, ahead of anything
 * typed there since. Answers whether it was put back, so the message box can read it. The copy goes
 * only once the draft holds its words: refused (the storage is full), it stays for the next page.
 *
 * Never while a page still open is sending it: decided once that page lets go, on the thread read
 * again (`readAgain`) if it had to wait, and left kept if that read fails. `still`: whether the page
 * asking still wants it.
 */
export async function putBackFirstMessage(
  channelId: string,
  delivered: boolean,
  still: () => boolean = () => true,
  readAgain: ThreadRead = async () => null,
): Promise<boolean> {
  const key = keptKey(channelId);
  const draftKey = draftKeyOf(channelId);
  const wanted = () => still() && !sendingHere.has(channelId) && !going();
  if (!key || !draftKey || !wanted() || !readSavedDraft(key)) return false;
  const putBack = await whenNoPageHolds(key, async (waited) => {
    if (!wanted() || !readSavedDraft(key)) return false;
    const thread = waited ? await readAgain() : null;
    if (waited && thread === null) return false;
    const kept = readSavedDraft(key);
    if (!kept || !wanted()) return false;
    const got =
      delivered || (thread?.some(({ role }) => role === "user") ?? false);
    const owed =
      !got && !boxBeginsWith(readSavedDraft(draftKey), wordsKept(kept));
    if (owed && !saveAhead(draftKey, kept)) return false;
    writeSavedDraft(key, undefined);
    return owed;
  });
  return putBack ?? false;
}

/**
 * EVERY MESSAGE, NOT ONLY A NEW CONVERSATION'S FIRST, IS KEPT IN THIS BROWSER UNTIL THE SERVER HAS IT.
 *
 * A message is drawn as sent, with "Thinking" under it, the moment Send is pressed, and the box
 * empties. The page sends it only once the conversation has joined its thread and read its history
 * (`deliver` waits for the join), a second or more on a long conversation, and the run's request is
 * then on its way. A page reloaded, closed or put away in that moment lost the message: never stored,
 * the Bot never asked, the box empty. Found in the end-to-end run on staging, where a message sent as
 * a conversation opened was gone after a reload a second later.
 *
 * So every message is kept here from the moment it is drawn until the run that answers it has started
 * on the server (`forgetUnsent`). Opened again after a page that never got that far, the conversation
 * reads its thread, and only if the message is not in it are its words put back in the message box,
 * with the conversation saying it wasn't sent (`putBackUnsent`), for the person to send. It is never
 * lost, and never sent again by itself.
 *
 * DECIDED BY THE MESSAGE'S ID, NEVER BY ITS WORDS. The server keeps the id the browser gives a
 * person's message (checked on staging: the thread read returns the id the run sent), as the AI SDK
 * keys a restored message by its id (ai-sdk.dev, troubleshooting/repeated-assistant-messages). Decided
 * by its words, a short message ("ok", "yes", "continue") the thread already held, or held inside a
 * longer one ("look"), was taken as delivered and lost on the reload it was kept for.
 *
 * KEPT PER MESSAGE, WHERE EVERY TAB READS IT, AND THE SENDING PAGE'S WHILE IT IS OPEN (see "A kept
 * copy is the page's that sent it", above). Kept in the tab only (`sessionStorage`), a tab closed
 * before the run started took the message with it. Kept under the conversation alone, two tabs
 * sending in one conversation wrote over each other's copy. ChatGPT keeps its box's words where
 * every tab reads them (`localStorage`, community.openai.com/t/1392750, 26 Aug 2026), as Stream's
 * chat SDK keeps a draft per conversation (getstream.io, "Storing message drafts"). Without Web Locks
 * the copy stays in the tab, as it was before.
 */

/** Where a kept message is: `unsent` while on its way, `unsent-back` once handed back to the box. */
function unsentKey(
  channelId: string,
  slot: string,
  back = false,
): string | undefined {
  return savedDraftKey(
    `${back ? "unsent-back" : "unsent"}:${channelId}:${slot}`,
  );
}

/**
 * A message's own place among a conversation's kept messages: its id, or, before it has one (handed
 * to a conversation still opening), a name of its own that no request ever carried.
 */
function slotOf(messageId: string | undefined): string {
  return messageId
    ? `id:${messageId}`
    : `new:${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

/** The id a kept message was sent under, if it got one. */
function idOf(slot: string): string | null {
  return slot.startsWith("id:") ? slot.slice(3) : null;
}

/** Where a kept message goes: every tab's storage, where a page can hold it; else this tab's. */
function keptWhere() {
  return webLocks()
    ? { read: readSavedDraft, write: writeSavedDraft, store: localStore }
    : { read: readTabDraft, write: writeTabDraft, store: sessionStore };
}

/** The messages a conversation has kept, of any page: each one's place, the oldest first. */
function keptSlots(channelId: string): string[] {
  const where = keptWhere();
  const found = new Map<string, number>();
  for (const back of [false, true]) {
    const prefix = unsentKey(channelId, "", back);
    if (!prefix) return [];
    let names: string[];
    try {
      const store = where.store();
      names = Array.from({ length: store.length }, (_, index) =>
        store.key(index),
      ).filter((name): name is string => name?.startsWith(prefix) === true);
    } catch {
      return [];
    }
    for (const name of names) {
      const kept = where.read(name);
      if (!kept) continue;
      let slot: string;
      try {
        slot = decodeURIComponent(name.slice(prefix.length));
      } catch {
        continue;
      }
      found.set(slot, Math.min(found.get(slot) ?? kept.savedAt, kept.savedAt));
    }
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([slot]) => slot);
}

/** A message this page keeps: its place, its words and files, whether they went back to the box. */
type KeptHere = {
  slot: string;
  message: SavedDraft;
  back: boolean;
  letGo: () => void;
};

/**
 * The messages each conversation keeps in this page, by their place: the one on its way, and any
 * that failed whose words nothing else holds yet.
 */
const keptHere = personalMemory<Map<string, KeptHere>>(
  "openbot:kept-here:",
  (all) => {
    for (const kept of all.values()) kept.letGo();
  },
);

function setKeptHere(channelId: string, kept: KeptHere): void {
  const all = keptHere.get(channelId) ?? new Map<string, KeptHere>();
  all.set(kept.slot, kept);
  keptHere.set(channelId, all);
}

function dropKeptHere(channelId: string, kept: KeptHere): void {
  const all = keptHere.get(channelId);
  if (all?.get(kept.slot) !== kept) return;
  all.delete(kept.slot);
  if (all.size === 0) keptHere.delete(channelId);
}

/** Write this page's kept message where it now is: on its way, or handed back. Whether it is there. */
function writeKeptHere(channelId: string, kept: KeptHere): boolean {
  const onItsWay = unsentKey(channelId, kept.slot);
  const handedBack = unsentKey(channelId, kept.slot, true);
  if (!onItsWay || !handedBack) return false;
  const { write } = keptWhere();
  if (kept.back) {
    // The box holds the words already, so the room this copy took is the other's.
    write(onItsWay, undefined);
    return write(handedBack, kept.message);
  }
  if (!write(onItsWay, kept.message)) return false;
  write(handedBack, undefined);
  return true;
}

/** Whether `words` are among `all`, as lines of their own: a message sent again, or sent with others. */
function carries(all: string, words: string): boolean {
  return words ? `\n${all}\n`.includes(`\n${words}\n`) : all === words;
}

/**
 * Keep a message until the server has it. One kept before it gives way when its words are somewhere
 * else by now: in the box, or in this message. One whose words nothing else holds stays.
 * `messageId`: the id it is sent under; absent before it has one (handed to a conversation still
 * opening), when no request has carried it yet. Answers whether the browser keeps it.
 */
export function keepUnsent(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
  messageId?: string,
): boolean {
  sendingHere.add(channelId);
  const slot = slotOf(messageId);
  const onItsWay = unsentKey(channelId, slot);
  if (!onItsWay) {
    forgetUnsent(channelId);
    return false;
  }
  const now = Date.now();
  const kept: KeptHere = {
    slot,
    message: {
      segments: wordsToSegments(text),
      staged: attachments.flatMap((attachment) => {
        const file = toSavedStagedFile(attachment, now);
        return file ? [file] : [];
      }),
      heldFiles: 0,
      savedAt: now,
    },
    back: false,
    letGo: () => {},
  };
  /*
   * The new copy is written before the one it replaces goes: a Home hand-off's copy (kept before it
   * had an id, `sendOnOpen`) gives way to the same message under its id, and a reload in between
   * found neither.
   */
  const words = wordsKept(kept.message);
  const givingWay = [...(keptHere.get(channelId)?.values() ?? [])].filter(
    (before) =>
      before.slot === slot ||
      before.back ||
      // Kept with no id: handed to a box that was opening, which holds the words or is sending them.
      idOf(before.slot) === null ||
      carries(words, wordsKept(before.message)),
  );
  let saved = false;
  // Held by its name on its way, handed back or not: one lock for the message.
  kept.letGo = holdWhileHere(onItsWay, () => {
    saved = writeKeptHere(channelId, kept);
  });
  for (const before of givingWay) {
    dropKeptHere(channelId, before);
    letGoOf(channelId, before, before.slot !== slot);
  }
  setKeptHere(channelId, kept);
  // Refused for want of room: once more, in the room those left.
  if (!saved && givingWay.length > 0) saved = writeKeptHere(channelId, kept);
  /*
   * ONE MESSAGE, ONE COPY. A new conversation's first message (`keepFirstMessage`) is this one, kept
   * under its id from here on, once it is saved so. Kept both ways, a page reloaded as it left put the
   * words back twice (found in Chromium, 1 Jan 2027), and only the copy with an id can be taken out
   * again when the message turns up after all.
   */
  if (saved) firstKeptElsewhere(channelId, words);
  return saved;
}

/**
 * The box a message was typed in has let go of its words. A copy the browser had no room for beside
 * them is kept now, in the room they left: Home's and New Subthread's box hold the words until their
 * conversation has them, and a message it has not sent yet was otherwise in neither place.
 */
export function keepInRoomLeft(channelId: string): void {
  if (going()) return;
  const { read } = keptWhere();
  for (const kept of keptHere.get(channelId)?.values() ?? []) {
    const onItsWay = unsentKey(channelId, kept.slot);
    if (onItsWay && !kept.back && !read(onItsWay))
      writeKeptHere(channelId, kept);
  }
}

/** Let go of `kept`, this page's: its copy too, unless a newer copy of the same message took its place. */
function letGoOf(channelId: string, kept: KeptHere, copyToo: boolean): void {
  if (copyToo) {
    const { write } = keptWhere();
    for (const back of [false, true]) {
      const key = unsentKey(channelId, kept.slot, back);
      if (key) write(key, undefined);
    }
  }
  // And what its failed send put back in the box: the box is the person's from here on.
  const draftKey = draftKeyOf(channelId);
  if (draftKey) recordPutBack(draftKey, null);
  // Gone before the lock is, so a page waiting on it finds nothing.
  kept.letGo();
}

/**
 * A FAILED SEND'S COPY IS LET GO, OR MARKED AS HANDED BACK, ONLY BY WHAT TOOK ITS WORDS, IN THE STEP
 * THAT SAVED THEM, AND ONLY IF THEY WERE SAVED. Until then it is a message on its way, and the next page
 * puts it back.
 *
 * FOUND IN CI (WebKit on Linux, 2 Jan 2027): the send marked its copy as handed back as it failed, and
 * the box saved the words later, once it had drawn them. A page reloaded while its request was out
 * sees that request fail as it goes, and went in between: the next page found the mark, no words in
 * the box, and took them as removed by the person. The message was gone, with nothing said.
 *
 * So `say` marks nothing. What takes the words does, in one step with its own save:
 * - the box (composer.tsx), and a box given the words of a send that had none (`putInBox`), mark the
 *   copy as handed back (`handBackUnsent`);
 * - the queue, which keeps them itself (conversation-view.tsx), lets it go (`queueKeepsUnsent`);
 * - a box that closed before its send was over takes nothing: the copy is the next opening's
 *   (`leaveUnsent`).
 */

/**
 * The server has the message `id` (its run started), or what took its words keeps them. Without an
 * id, everything this page keeps for the conversation.
 */
export function forgetUnsent(channelId: string, id?: string): void {
  /*
   * A page going keeps it, whatever its send made of its requests being stopped: the next page
   * reads the thread, and lets it go there if the server had it after all.
   */
  if (!going()) dropUnsent(channelId, id);
}

/**
 * The queue has the message `id` again, saved where a reload finds it: the copy goes, on a page that is
 * going too. Left, the next page would put the words in the box and send them from the queue as well.
 */
export function queueKeepsUnsent(channelId: string, id: string): void {
  dropUnsent(channelId, id);
}

function dropUnsent(channelId: string, id?: string): void {
  for (const kept of [...(keptHere.get(channelId)?.values() ?? [])]) {
    if (id !== undefined && kept.slot !== slotOf(id)) continue;
    dropKeptHere(channelId, kept);
    letGoOf(channelId, kept, true);
  }
}

/** Whether this page keeps a message of the conversation's, for the server or the next page. */
export function keepsUnsent(channelId: string): boolean {
  return keptHere.has(channelId);
}

/**
 * The failed message `id` has its words saved in the box. Called in the step that saved them, never
 * before. Kept a little longer as handed back: a page gone before it could say so (reloaded while the
 * run's request was on its way) leaves the next one to say the message wasn't sent, if the words are
 * still in the box. The id stays with it: the request may have reached the server before the page
 * went. Still this page's.
 */
export function handBackUnsent(channelId: string, id: string): void {
  // A page going never draws its box again: the copy stays on its way, for the next page.
  if (going()) return;
  const kept = keptHere.get(channelId)?.get(slotOf(id));
  if (!kept) return;
  kept.back = true;
  // Written now, unless the copy is gone (decided by another page).
  const onItsWay = unsentKey(channelId, kept.slot);
  const { read } = keptWhere();
  if (onItsWay && read(onItsWay)) writeKeptHere(channelId, kept);
}

/**
 * The box is sending what it holds of the failed message `id`, whose words it could not save: the
 * copy stays until the message kept next takes its place (`keepUnsent`).
 */
export function sendsInstead(channelId: string, id: string): void {
  const kept = keptHere.get(channelId)?.get(slotOf(id));
  if (kept) kept.back = true;
}

/**
 * The message `id` failed and the queue took back what it had put in it: what is left of it is `text`
 * and `attachments`, still on their way back to the box.
 */
export function keepUnsentOnly(
  channelId: string,
  id: string,
  text: string,
  attachments: readonly Attachment[],
): void {
  if (keptHere.get(channelId)?.has(slotOf(id)))
    keepUnsent(channelId, text.trim(), attachments, id);
}

/**
 * The message `id` failed, or ended with no word of its start, with its box closed: nothing on this
 * page holds its words. Its copy stays, held by nobody, and the next opening of the conversation, on
 * this page or another, settles it by its id (`putBackUnsent`). Answers whether there was a copy to
 * leave: none once its run was heard to begin.
 */
export function leaveUnsent(channelId: string, id: string): boolean {
  const kept = keptHere.get(channelId)?.get(slotOf(id));
  if (!kept) return false;
  dropKeptHere(channelId, kept);
  if (!keptHere.has(channelId)) sendingHere.delete(channelId);
  kept.letGo();
  return true;
}

/** The words a kept message carries. */
function wordsKept(kept: { segments: { type: string; text?: string }[] }) {
  return kept.segments
    .flatMap((segment) =>
      segment.type === "text" && segment.text ? [segment.text] : [],
    )
    .join("")
    .trim();
}

/** Whether the box's draft begins with `words`, as a send handed back puts them (ahead of the rest). */
function boxBeginsWith(typed: SavedDraft | undefined, words: string) {
  if (!typed || !words) return false;
  const inBox = wordsKept(typed);
  return (
    inBox === words ||
    inBox.startsWith(`${words} `) ||
    inBox.startsWith(`${words}\n`)
  );
}

/**
 * `putBack`: what is in the box for it, recorded under its id (`recordPutBack`), for the page to take
 * out again if the message turns up after all (`watchForLateArrival`). Null without an id.
 */
type Unsent = {
  said: "put back" | "in the box";
  id: string | null;
  putBack: PutBack | null;
};

/**
 * Settle a message an earlier page kept and never saw leave, once the conversation's thread has been
 * read. `inThread`: the ids of the messages in the thread. A message whose id is there reached the
 * server, and the kept copy is let go. Otherwise its words go back in the conversation's box, ahead
 * of anything the person has typed there since. Answers "put back" when they were, so the box reads
 * them; "in the box" when the page before handed them back there already; either way the
 * conversation says the message wasn't sent. Null when there is nothing to say. The kept copy is let
 * go only once this is decided. `id` is the id it was sent under, for Try again to send it under
 * again, so the server can tell a second copy of it.
 *
 * Never while a page still open keeps it: that page is sending it. Decided once that page lets go,
 * on the thread read again (`readAgain`) if it had to wait, and left kept if that read fails. Of the
 * kept messages, the oldest there is something to say about; any after it wait for the next
 * opening. `still`: whether the page asking still wants it, asked once it holds the message.
 */
export async function putBackUnsent(
  channelId: string,
  inThread: ReadonlySet<string>,
  still: () => boolean = () => true,
  readAgain: ThreadRead = async () => null,
  askServer?: AskServer,
): Promise<Unsent | null> {
  const wanted = () => still() && !sendingHere.has(channelId) && !going();
  if (!wanted()) return null;
  for (const slot of keptSlots(channelId)) {
    const onItsWay = unsentKey(channelId, slot);
    const handedBack = unsentKey(channelId, slot, true);
    if (!onItsWay || !handedBack) return null;
    const { read } = keptWhere();
    const settled = await whenNoPageHolds(onItsWay, async (waited) => {
      // Gone: the page that kept it saw the server take it, or another page took it.
      if (!wanted() || !(read(onItsWay) ?? read(handedBack))) return null;
      const thread = waited ? await readAgain() : null;
      if (waited && thread === null) return null;
      if (!wanted()) return null;
      const ids = thread
        ? new Set([...inThread, ...thread.map(({ id }) => id)])
        : inThread;
      const id = idOf(slot);
      if (id === null || ids.has(id) || !askServer)
        return settleKept(channelId, slot, ids);
      // Not in the page read, which is not the whole conversation: the server says whether it has it.
      const has = await askServer(id);
      // Not asked yet (the read failed): kept, for the next page to ask. Never settled on no answer.
      if (has === null || !wanted()) return null;
      /*
       * Only a server that has shown it never had the message has it said as not sent, with Try
       * again. One it has is let go with nothing said; so is one it can't answer for, as where there
       * is nothing to ask: a send offered again on no proof may be a second send.
       */
      return settleKept(channelId, slot, ids, has !== false);
    });
    if (settled) return settled;
    if (!wanted()) return null;
  }
  return null;
}

/**
 * Decide on one kept message no page holds, and let it go. See `putBackUnsent`. `quietly`: the server
 * has it, or can't say it doesn't: let go with nothing said, offered or put back.
 */
function settleKept(
  channelId: string,
  slot: string,
  inThread: ReadonlySet<string>,
  quietly = false,
): Unsent | null {
  const onItsWay = unsentKey(channelId, slot);
  const handedBackKey = unsentKey(channelId, slot, true);
  const draftKey = draftKeyOf(channelId);
  if (!onItsWay || !handedBackKey || !draftKey) return null;
  const { read, write } = keptWhere();
  const kept = read(onItsWay);
  const handedBack = read(handedBackKey);
  const message = kept ?? handedBack;
  // Taken by another page already.
  if (!message) return null;
  const id = idOf(slot);
  const words = wordsKept(message);
  const typed = readSavedDraft(draftKey);
  const decided: "put back" | "in the box" | null =
    // The server has it: nothing to say. No id: it never had one, so no request ever carried it.
    quietly || (id !== null && inThread.has(id))
      ? null
      : !words && message.staged.length === 0
        ? null
        : kept
          ? /*
             * Its words at the start of the box already: a page that went as its send failed put
             * them there before it could hand its copy back (`handBackUnsent` keeps it, going).
             * Said, never put in twice.
             */
            boxBeginsWith(typed, words)
            ? "in the box"
            : "put back"
          : // Handed back: still at the start of the box, or taken out by the person, theirs to drop.
            boxBeginsWith(typed, words)
            ? "in the box"
            : null;
  const between = typed && typed.segments.length > 0 ? "\n\n" : "";
  // Refused (the storage is full): the copy is the only one there is, and stays for the next page.
  if (decided === "put back" && kept && !saveAhead(draftKey, kept)) return null;
  // Decided, and the words are in the box if they are owed there: the kept copy goes now.
  write(onItsWay, undefined);
  write(handedBackKey, undefined);
  if (decided === null) return null;
  const putBack =
    id === null
      ? null
      : decided === "put back" && kept
        ? putBackOf(
            draftKey,
            id,
            segmentsToPlainText(kept.segments),
            between,
            kept,
          )
        : putBackOf(draftKey, id, words, null, message);
  // Recorded as any failed send's put-back is, so the next page takes it out too if the server has it.
  if (putBack) recordPutBack(draftKey, putBack);
  return { said: decided, id, putBack };
}

/**
 * What is in the box at `draftKey` for message `id`: `words` at its start, then `between` (null: the
 * space the box has there), and the message's files that are on the strip. Null when the box doesn't
 * begin with the words.
 */
function putBackOf(
  draftKey: string,
  id: string,
  words: string,
  between: string | null,
  message: SavedDraft,
): PutBack | null {
  const box = readSavedDraft(draftKey);
  if (!box) return null;
  const whole = segmentsToPlainText(box.segments);
  if (!whole.startsWith(words)) return null;
  const onStrip = new Set(box.staged.map((file) => file.attachmentId));
  return {
    id,
    words,
    between: between ?? /^\s*/.exec(whole.slice(words.length))?.[0] ?? "",
    whole,
    files: message.staged
      .map((file) => file.attachmentId)
      .filter((file) => onStrip.has(file)),
  };
}

/**
 * The longest each look again at the thread waits, for a message said as not sent (`putBackUnsent`):
 * doubling from half a second, about 15 seconds in all, each at least half its wait and the rest at
 * random (`equalJitter`), so the tabs of one outage don't all read at once.
 */
export const LATE_ARRIVAL_WAITS_MS = [500, 1_000, 2_000, 4_000, 8_000] as const;

/**
 * A MESSAGE SAID AS NOT SENT MAY STILL ARRIVE. One read of the thread decides whether a kept message
 * reached the server (`putBackUnsent`), but a run's request that left just before its page went can
 * reach the server after that read: the page said "not sent" and put the words back in the box, and a
 * moment later the message and its answer were in the conversation, with the words still there to send
 * twice. An answer that may still be on its way is not a "no", as a request with no answer is retried,
 * never refused (Stripe, "Idempotent requests"; a first message's start, `start-try.ts`).
 *
 * So the thread is read again for its id, a few times, each wait longer and jittered
 * (`LATE_ARRIVAL_WAITS_MS`), up to about 15 seconds. As soon as the id shows: the put-back is taken out
 * of the box, only while the box is exactly as it left it (`takeOut`), and the answer is "arrived",
 * for the conversation to take back what it said and read its history. It stops, with null, once the
 * box changes, once `still` says no (Try again sent it, the page went), or at the end of the waits.
 * Try again sends it under the same id (`sendUnsentAgain`), so a message that lands meanwhile is one
 * message to the server, never two.
 */
export async function watchForLateArrival(
  channelId: string,
  putBack: PutBack,
  readAgain: ThreadRead,
  still: () => boolean,
  pause: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => setTimeout(done, equalJitter(ms))),
): Promise<{ tookOut: boolean } | null> {
  const draftKey = draftKeyOf(channelId);
  if (!draftKey) return null;
  const boxAsLeft = () => {
    const box = readSavedDraft(draftKey);
    return (
      box !== undefined && segmentsToPlainText(box.segments) === putBack.whole
    );
  };
  for (const wait of LATE_ARRIVAL_WAITS_MS) {
    await pause(wait);
    // A page going decides on nothing: the next page reads the thread and takes it out there.
    if (!still() || going() || !boxAsLeft()) return null;
    const thread = await readAgain();
    if (!still() || going() || !boxAsLeft()) return null;
    if (!thread?.some(({ id }) => id === putBack.id)) continue;
    // Arrived: its record goes, as the put-back it recorded is settled here.
    if (putBacksHere.get(draftKey)?.key === putBackKey(draftKey, putBack.id))
      recordPutBack(draftKey, null);
    return { tookOut: takeOut(draftKey, putBack, new Set([putBack.id])) };
  }
  return null;
}

/**
 * THE ID A FAILED SEND WENT UNDER, BESIDE ITS ERROR (`say`). Whatever puts the failed message's words
 * back in the box (`putInBox` for a send with no box of its own; the box itself, composer.tsx, for one
 * typed there) records what it put back under this id (`recordPutBack`).
 */
const sentUnder = new WeakMap<object, string>();

/** Note the id a failed send went under, beside the error it failed with. */
export function noteSentUnder(error: unknown, id: string): void {
  if (typeof error === "object" && error !== null && !sentUnder.has(error))
    sentUnder.set(error, id);
}

/** The id a failed send went under, if it got that far. */
export function sentUnderOf(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? sentUnder.get(error)
    : undefined;
}

/**
 * WHAT A FAILED SEND PUT BACK IN THE BOX, RECORDED UNDER THE MESSAGE'S ID. A page that goes away while
 * the run's request is out sees that request fail, though the server may have the message: its words
 * went back in the box, and the next page showed the message, its answer, and the same words ready to
 * send twice (CI on #4776). A starter, a Bot's button, a first message and a message typed in the box
 * all go the same way. So the next page takes them out again (`takeBackDelivered`), only when this
 * record says that message put them there and the thread has it under its id: never by the words
 * alone, which the person may have typed themselves. And only while the box is exactly as the put-back
 * left it (`whole`): changed in any way since, it is the person's, and left alone.
 *
 * KEPT AS THE MESSAGE'S COPY IS ("A kept copy is the page's that sent it", above): where every tab
 * reads it, one per message id, held by the page that wrote it until that page goes, and taken once,
 * by one page, under its lock. Kept in the tab, it went with a tab closed after its send failed, as
 * the box's words did not (they are kept where every tab reads them): the next tab showed the message,
 * its answer, and the same words ready to send twice.
 *
 * `words` went in at the start of the box, then `between`, then what was there already; `files`, the
 * ids of the files that went in with them, ahead of the rest.
 */
export type PutBack = {
  id: string;
  words: string;
  between: string;
  whole: string;
  files: string[];
};

/**
 * Where the records of a box's put-backs begin: beside the box's own draft, but under a name of their
 * own, so the sweep of old drafts (`saved-draft.ts`) never reads one as a draft and drops it.
 */
function putBackPrefix(draftStorageKey: string): string {
  return `${PUT_BACK_PREFIX}${draftStorageKey}#`;
}

const PUT_BACK_PREFIX = "openbot:composer-put-back:";

/** Where the record of the put-back of message `id` into a box is. */
function putBackKey(draftStorageKey: string, id: string): string {
  return `${putBackPrefix(draftStorageKey)}${encodeURIComponent(id)}`;
}

/**
 * The record at `key`, in `store`. One nobody has come back to in a long while, or with no date, is
 * dropped as a draft is (`keptTooLong`): it holds the person's words.
 */
function readPutBack(
  key: string,
  store: Storage = keptWhere().store(),
): PutBack | null {
  try {
    const raw = store.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed === null) return null;
    if (
      typeof parsed !== "object" ||
      !("savedAt" in parsed) ||
      keptTooLong(parsed.savedAt)
    ) {
      store.removeItem(key);
      return null;
    }
    if (
      "id" in parsed &&
      typeof parsed.id === "string" &&
      "words" in parsed &&
      typeof parsed.words === "string" &&
      "between" in parsed &&
      typeof parsed.between === "string" &&
      "whole" in parsed &&
      typeof parsed.whole === "string" &&
      "files" in parsed &&
      Array.isArray(parsed.files) &&
      parsed.files.every((file) => typeof file === "string")
    )
      return {
        id: parsed.id,
        words: parsed.words,
        between: parsed.between,
        whole: parsed.whole,
        files: parsed.files,
      };
    return null;
  } catch {
    return null;
  }
}

function writePutBack(key: string, putBack: PutBack | null): void {
  try {
    const store = keptWhere().store();
    if (putBack)
      store.setItem(key, JSON.stringify({ ...putBack, savedAt: Date.now() }));
    else store.removeItem(key);
  } catch {
    /* Without storage the record lasts as long as the page, as the kept copy does. */
  }
}

// Swept once a visit with the drafts (`saved-draft.ts`): where every tab reads them, one left under a
// conversation nobody opens again would otherwise stay for good.
sweepWithDrafts(PUT_BACK_PREFIX, (key) => readPutBack(key, localStore()));

/** The put-back this page recorded in each box, by the box's draft key: its record, and the letting go. */
const putBacksHere = new Map<string, { key: string; letGo: () => void }>();

/**
 * Record what a failed send put back in the box kept at `draftStorageKey` (`savedDraftKey`), or
 * forget the record with null. One at a time per box: a new one takes the place of this page's last.
 */
export function recordPutBack(
  draftStorageKey: string,
  putBack: PutBack | null,
): void {
  const before = putBacksHere.get(draftStorageKey);
  if (before) {
    putBacksHere.delete(draftStorageKey);
    writePutBack(before.key, null);
    before.letGo();
  }
  if (!putBack) return;
  const key = putBackKey(draftStorageKey, putBack.id);
  putBacksHere.set(draftStorageKey, {
    key,
    letGo: holdWhileHere(key, () => writePutBack(key, putBack)),
  });
}

/**
 * The box's segments without `words` and `between` at their start, as a put-back left them. Null
 * when they are not there so.
 */
function withoutLeading(
  kept: SavedDraft["segments"],
  words: string,
  between: string,
): SavedDraft["segments"] | null {
  if (!words) return kept;
  // A run of text kept as several pieces reads as one.
  const segments = mergeAdjacentTextSegments(kept);
  const [first, ...rest] = segments;
  if (first?.type !== "text" || !first.text.startsWith(words)) return null;
  const after = first.text.slice(words.length);
  if (after === "") {
    if (rest.length === 0) return [];
    const next = rest[0];
    if (next?.type === "text" && next.text.startsWith(between)) {
      const left = next.text.slice(between.length);
      return left ? [{ ...next, text: left }, ...rest.slice(1)] : rest.slice(1);
    }
    return null;
  }
  if (!after.startsWith(between)) return null;
  const left = after.slice(between.length);
  return left ? [{ ...first, text: left }, ...rest] : rest;
}

/**
 * Settle what an earlier page's failed send put back in the box (`recordPutBack`), once the thread
 * has been read: `inThread`, the ids of its messages. The server has that message after all, so its
 * words and files come out of the box again, with nothing said, unless the box has changed in any way
 * since, when it is the person's and is left alone. Answers whether the box changed, so it reads the
 * draft again. The record goes either way: decided.
 *
 * Never while the page that put them there is open: that page's box shows them. Decided once it goes,
 * on the thread read again (`readAgain`) if it had to wait, and left recorded if that read fails.
 * `still`: whether the page asking still wants it.
 */
export async function takeBackDelivered(
  channelId: string,
  inThread: ReadonlySet<string>,
  still: () => boolean = () => true,
  readAgain: ThreadRead = async () => null,
  askServer?: AskServer,
): Promise<boolean> {
  const wanted = () => still() && !sendingHere.has(channelId) && !going();
  const draftKey = draftKeyOf(channelId);
  if (!draftKey || !wanted()) return false;
  const prefix = putBackPrefix(draftKey);
  const ownHere = putBacksHere.get(draftKey)?.key;
  let keys: string[];
  try {
    const store = keptWhere().store();
    keys = Array.from({ length: store.length }, (_, index) =>
      store.key(index),
    ).filter(
      (name): name is string =>
        name?.startsWith(prefix) === true && name !== ownHere,
    );
  } catch {
    return false;
  }
  let changed = false;
  for (const key of keys) {
    const tookOut = await whenNoPageHolds(key, async (waited) => {
      // Gone: another page decided on it, or the page that wrote it forgot it.
      if (!wanted() || !readPutBack(key)) return false;
      const thread = waited ? await readAgain() : null;
      if (waited && thread === null) return false;
      const putBack = readPutBack(key);
      if (!putBack || !wanted()) return false;
      const ids = thread
        ? new Set([...inThread, ...thread.map(({ id }) => id)])
        : new Set(inThread);
      // Not in the page read, which is not the whole conversation: the server says whether it has it.
      if (!ids.has(putBack.id) && askServer) {
        const has = await askServer(putBack.id);
        // Not asked yet (the read failed): the record stays, for the next page to ask.
        if (has === null || !wanted()) return false;
        // Only a server that has shown it has the message takes its words out of the box.
        if (has === true) ids.add(putBack.id);
      }
      writePutBack(key, null);
      return takeOut(draftKey, putBack, ids);
    });
    if (tookOut) changed = true;
    if (!wanted()) break;
  }
  return changed;
}

/** Take a put-back's words and files out of the box, if the thread has its message and the box is as it left it. */
function takeOut(
  draftKey: string,
  putBack: PutBack,
  inThread: ReadonlySet<string>,
): boolean {
  if (!inThread.has(putBack.id)) return false;
  const typed = readSavedDraft(draftKey);
  if (!typed || segmentsToPlainText(typed.segments) !== putBack.whole)
    return false;
  const segments = withoutLeading(
    typed.segments,
    putBack.words,
    putBack.between,
  );
  // Its files, wherever on the strip they came back: every one of them still there.
  const itsFiles = new Set(putBack.files);
  const onStrip = new Set(typed.staged.map((file) => file.attachmentId));
  if (!segments || putBack.files.some((file) => !onStrip.has(file)))
    return false;
  const rest = typed.staged.filter((file) => !itsFiles.has(file.attachmentId));
  writeSavedDraft(
    draftKey,
    segments.length === 0 && rest.length === 0
      ? undefined
      : { ...typed, segments, staged: rest, savedAt: Date.now() },
  );
  return true;
}

/**
 * Put a message's words in the conversation's box, ahead of anything typed there, a line apart: a
 * send with no box of its own (a starter, a button a Bot drew, a conversation's first message) that
 * failed is never lost, and Try again sends it from the box, as it sends one typed there. Nothing when
 * they are at the start of the box already. Answers whether they went in, so the box reads them.
 * `id`: the id the message went under, if it went: what went in is recorded under it, for the next
 * page to take out again if the server had the message after all (`takeBackDelivered`).
 */
export function putInBox(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
  id?: string,
): boolean {
  const draftKey = draftKeyOf(channelId);
  const words = text.trim();
  if (!draftKey || (!words && attachments.length === 0)) return false;
  const typed = readSavedDraft(draftKey);
  if (words && boxBeginsWith(typed, words)) {
    firstKeptElsewhere(channelId, words);
    if (id) handBackUnsent(channelId, id);
    return false;
  }
  const now = Date.now();
  const staged = attachments.flatMap((attachment) => {
    const file = toSavedStagedFile(attachment, now);
    return file ? [file] : [];
  });
  const segments = words ? [{ type: "text" as const, text: words }] : [];
  const between = "\n\n";
  const draft: SavedDraft = typed
    ? {
        ...typed,
        segments: [
          ...segments,
          ...(typed.segments.length > 0
            ? [{ type: "text" as const, text: between }, ...typed.segments]
            : []),
        ],
        staged: [...staged, ...typed.staged],
        savedAt: now,
      }
    : { segments, staged, heldFiles: 0, savedAt: now };
  // Refused (the storage is full): its kept copy stays as it is, for the next page to put back.
  if (!writeSavedDraft(draftKey, draft)) return false;
  firstKeptElsewhere(channelId, words);
  if (id) {
    recordPutBack(draftKey, {
      id,
      words,
      between,
      whole: segmentsToPlainText(draft.segments),
      files: staged.map((file) => file.attachmentId),
    });
    handBackUnsent(channelId, id);
  }
  return true;
}

/** For a test: forget what this page is sending, as a new page would. Its copies stay kept. */
export function forgetSendingHere(): void {
  sendingHere.clear();
  for (const letGo of firstHeldHere.values()) letGo();
  firstHeldHere.clear();
  keptHere.clear();
  for (const putBack of putBacksHere.values()) putBack.letGo();
  putBacksHere.clear();
}
keptByThePage(forgetSendingHere);
