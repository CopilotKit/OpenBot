import type { Attachment } from "@copilotkit/react-core/v2";
import { localStore, sessionStore } from "@openbot/shared/browser-storage";
import {
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
} from "prompt-area/helpers";
import type { PersonRecipient } from "@/components/channels/compose-state";
import type { ConversationModelInput } from "@/lib/models/queries";
import { organizationSignal } from "@/lib/organizations/current";
import { keptByThePage } from "@/lib/page-memory";
import { personalKey } from "@/lib/personal-memory";
import { stagedRowId } from "./attachments";

/**
 * AN UNSENT MESSAGE, KEPT PER CONVERSATION IN THIS BROWSER.
 *
 * Switching conversations remounts the composer, and a reload empties the page, so without this a
 * half-written reply and the files staged for it were gone the moment somebody looked at another
 * conversation. What is kept, under the organization, the person and the conversation:
 *
 * - the words, with their `@` and `/` chips, as the editor holds them;
 * - the files already uploaded for the message (their stored rows, which the server holds unsent
 *   for a day), and the upload group they were staged in, so the server keeps counting the same set;
 * - on a screen with no conversation yet, the picked files themselves, which have not been uploaded
 *   anywhere (`heldAttachmentsConfig`): in memory for this visit, and in IndexedDB for a reload.
 *
 * What was picked for the message on such a screen is kept beside it (`DraftPicks`).
 *
 * Sending clears it, because sending empties the composer. Nothing here talks to the server.
 */

const PREFIX = "openbot:composer-draft:";

/** How long the server holds a file staged for a message that was never sent (the upload's own docs). */
export const STAGED_FILE_HELD_MS = 24 * 60 * 60 * 1000;

/** A draft nobody has come back to for this long is dropped, so the browser does not keep them forever. */
const FORGOTTEN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * THE ONE RULE FOR HOW LONG ANYTHING KEPT FOR A PERSON'S BOX LASTS: a draft, its picks, and every
 * record kept beside it (kept-first-message.ts). Kept since `savedAt`, it is too old once nobody has
 * come back to it for `FORGOTTEN_AFTER_MS`; a record with no date is as old as can be. Whatever
 * reads one drops it then, and the once-a-visit sweep (`forgetOldDrafts`) drops the rest, so the
 * person's words never stay in the browser for good under a conversation nobody opens again.
 */
export function keptTooLong(savedAt: unknown, now = Date.now()): boolean {
  return typeof savedAt !== "number" || now - savedAt > FORGOTTEN_AFTER_MS;
}

/**
 * Records kept beside drafts under a name of their own (`prefix`), dropped by the same sweep: `read`
 * reads one, dropping it when it is too old (`keptTooLong`).
 */
export function sweepWithDrafts(
  prefix: string,
  read: (key: string) => unknown,
): void {
  sweeps.push({ prefix, read, done: false });
}

/** A file already uploaded for this message: enough to draw its chip and send it, never its bytes. */
export type SavedStagedFile = {
  attachmentId: string;
  /** The `url` source the upload answered with. */
  url: string;
  mimeType?: string;
  filename?: string;
  size?: number;
  /** When it was uploaded, to tell whether the server can still be holding it. */
  stagedAt: number;
  /**
   * A long paste's words (`pasted-text.ts`), so its tile can still put them back in the box. The same
   * words a box holding the paste as typed text would have kept here.
   */
  pastedText?: string;
};

export type SavedDraft = {
  segments: Segment[];
  uploadGroup?: string;
  staged: SavedStagedFile[];
  /** Files held in this browser for a screen with no conversation yet; their bytes are kept apart. */
  heldFiles: number;
  savedAt: number;
};

/**
 * Where one conversation's draft is kept, or undefined when the organization or the person is not
 * known yet: a draft is somebody's, and is never written where another person could open it.
 */
export function savedDraftKey(draftKey: string): string | undefined {
  return personalKey(PREFIX, draftKey);
}

/** `name` under `prefix`, for this person in this organization (lib/personal-memory.ts). */
export { personalKey };

const SENDING_PREFIX = "openbot:composer-sending:";

/**
 * A NEW CONVERSATION'S BOX WHOSE SEND HAD NOT YET MADE ITS CONVERSATION. Each visit to a new
 * conversation keeps its draft under a name of its own, so a page that died while its Send was
 * still making the conversation left the words under a name no later visit asks for. This is that
 * name, kept until the conversation is made, for the next new conversation to open with
 * (`sendingDraftLeftBehind`).
 */
export function rememberSendingDraft(group: string, draftKey: string) {
  const key = personalKey(SENDING_PREFIX, group);
  if (!key) return;
  try {
    localStore().setItem(key, draftKey);
  } catch {
    /* Without storage the words last as long as the page. */
  }
}

/** The Send from `group` made its conversation, or gave its words back to the box: nothing is left behind. */
export function forgetSendingDraft(group: string) {
  const key = personalKey(SENDING_PREFIX, group);
  if (!key) return;
  try {
    localStore().removeItem(key);
  } catch {
    /* Nothing was kept. */
  }
}

/** The draft a page of `group` left behind when it died mid-Send, if its words are still kept. */
export function sendingDraftLeftBehind(group: string): string | undefined {
  const key = personalKey(SENDING_PREFIX, group);
  if (!key) return undefined;
  try {
    const draftKey = localStore().getItem(key);
    if (!draftKey) return undefined;
    const saved = savedDraftKey(draftKey);
    if (saved && readSavedDraft(saved)) return draftKey;
    localStore().removeItem(key);
    return undefined;
  } catch {
    return undefined;
  }
}

export function readSavedDraft(key: string): SavedDraft | undefined {
  // The first box read in a visit drops what nobody came back to, wherever it was kept.
  forgetOldDrafts();
  try {
    const raw = localStore().getItem(key);
    if (!raw) return undefined;
    const draft = parseDraft(JSON.parse(raw));
    if (!draft || keptTooLong(draft.savedAt)) {
      localStore().removeItem(key);
      return undefined;
    }
    return draft;
  } catch {
    return undefined;
  }
}

/**
 * Keep `draft` under `key`, or forget it when there is nothing in it. Answers whether it is so now:
 * false when the browser refused it, for a caller holding the only other copy of the words.
 */
export function writeSavedDraft(
  key: string,
  draft: SavedDraft | undefined,
): boolean {
  try {
    if (!draft || isEmptyDraft(draft)) {
      localStore().removeItem(key);
      return true;
    }
    localStore().setItem(key, JSON.stringify(draft));
    forgetOldDrafts();
    return true;
  } catch {
    /* Storage can be full or turned off; the draft then lasts as long as the composer does. */
    return false;
  }
}

/**
 * A draft kept in this tab only (`sessionStorage`): it outlives a reload of the tab and no other tab
 * reads it. Read as `readSavedDraft` reads one.
 */
export function readTabDraft(key: string): SavedDraft | undefined {
  try {
    const raw = sessionStore().getItem(key);
    if (!raw) return undefined;
    const draft = parseDraft(JSON.parse(raw));
    if (!draft || keptTooLong(draft.savedAt)) {
      sessionStore().removeItem(key);
      return undefined;
    }
    return draft;
  } catch {
    return undefined;
  }
}

/** Keep `draft` under `key` in this tab only. Otherwise as `writeSavedDraft`, its answer too. */
export function writeTabDraft(
  key: string,
  draft: SavedDraft | undefined,
): boolean {
  try {
    if (!draft || isEmptyDraft(draft)) sessionStore().removeItem(key);
    else sessionStore().setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    /* Storage can be full or turned off; the draft then lasts as long as the page does. */
    return false;
  }
}

/** The name a conversation's box keeps its unsent message under. */
export function conversationDraftKey(conversationId: string): string {
  return `conversation:${conversationId}`;
}

/**
 * Send has cleared the editor, but the message can't leave until the tagged Bots have joined.
 * Leaving the organization unmounts the editor, so its usual put-back cannot run. Keep the
 * original storage key and put the chips and words ahead of anything typed meanwhile. Release
 * this before dispatch: once the message has gone out the server may already have it.
 */
export function keepWhileAddingBots(channelId: string) {
  const visit = organizationSignal();
  const key = savedDraftKey(conversationDraftKey(channelId));
  const sent = key && readSavedDraft(key);
  const restore = () => {
    if (!key || !sent) return;
    const later = readSavedDraft(key);
    if (!later) return writeSavedDraft(key, sent);
    if (JSON.stringify(later) === JSON.stringify(sent)) return;
    const ids = new Set(sent.staged.map((file) => file.attachmentId));
    writeSavedDraft(key, {
      ...sent,
      segments: mergeAdjacentTextSegments([
        ...sent.segments,
        { type: "text", text: " " },
        ...later.segments,
      ]),
      staged: [
        ...sent.staged,
        ...later.staged.filter((file) => !ids.has(file.attachmentId)),
      ],
      savedAt: Date.now(),
    });
  };
  visit.addEventListener("abort", restore, { once: true });
  return { visit, release: () => visit.removeEventListener("abort", restore) };
}

/** Whether the box kept under `draftKey` holds something unsent: words, a chip or a file. */
export function hasUnsentDraft(draftKey: string): boolean {
  const key = savedDraftKey(draftKey);
  // An empty draft is never kept (`writeSavedDraft`), so one that is there holds something.
  return key !== undefined && readSavedDraft(key) !== undefined;
}

/**
 * Put `words` in the box kept under `draftKey`, unsent, for the next time it opens: a link's `?ask=`
 * for a conversation, as Home's box takes it. They take the place of what was kept there, as Home's
 * box takes a link's words in place of its own. False when the person isn't known yet.
 */
export function putWordsInBox(draftKey: string, words: string): boolean {
  const key = savedDraftKey(draftKey);
  if (!key) return false;
  writeSavedDraft(key, {
    segments: [{ type: "text", text: words }],
    staged: [],
    heldFiles: 0,
    savedAt: Date.now(),
  });
  return true;
}

/** Forget the draft a box keeps under `draftKey` (the composer's own name for it). */
export function forgetSavedDraft(draftKey: string) {
  const key = savedDraftKey(draftKey);
  if (!key) return;
  writeSavedDraft(key, undefined);
  saveHeldFiles(key, []);
  forgetDraftPicks(draftKey);
}

const PICKS_PREFIX = "openbot:composer-picks:";

/**
 * WHAT WAS PICKED FOR A MESSAGE WHOSE CONVERSATION DOESN'T EXIST YET, kept as long as its words are
 * and under the same name. A conversation keeps its picks on the server; before there is one they
 * lived only in the page, so a full page load away and back (adding a card, a reload) brought the
 * words back and quietly put the model back to the default.
 *
 * Kept apart from the words, which the box writes on every key.
 */
export type DraftPicks = {
  /** The model, its effort and its AI connection, picked before the Bot is (`usePickedBotModel`). */
  model?: ConversationModelInput;
  /** The same, picked for the one Bot in To:, whose default it is read against. */
  chosenBotModel?: ConversationModelInput;
  /** Skip approvals, on or off. */
  skipApprovals?: boolean;
  /** Who is in To:. */
  to?: { botIds: string[]; people: PersonRecipient[] };
};

function readKeptPicks(key: string): DraftPicks {
  try {
    const kept = JSON.parse(localStore().getItem(key) ?? "null");
    if (!kept) return {};
    if (!keptTooLong(kept.savedAt)) return parsePicks(kept);
    localStore().removeItem(key);
  } catch {
    /* Nothing that can be read was kept. */
  }
  return {};
}

/**
 * The picks kept for the box `draftKey`, as it opens.
 *
 * SKIP APPROVALS COMES BACK ONLY WITH THE MESSAGE IT WAS CHOSEN FOR. With no words or files kept it
 * is let go here, so it can't be found on, days later, under a message it was never meant for.
 */
export function readDraftPicks(draftKey: string): DraftPicks {
  const key = personalKey(PICKS_PREFIX, draftKey);
  if (!key) return {};
  const picks = readKeptPicks(key);
  if (picks.skipApprovals === undefined) return picks;
  const saved = savedDraftKey(draftKey);
  if (saved && readSavedDraft(saved)) return picks;
  keepDraftPicks(draftKey, { skipApprovals: undefined });
  const { skipApprovals: _, ...rest } = picks;
  return rest;
}

/** Keep these picks for the box `draftKey`, beside its others. Undefined forgets one. */
export function keepDraftPicks(draftKey: string, change: DraftPicks) {
  const key = personalKey(PICKS_PREFIX, draftKey);
  if (!key) return;
  const picks = { ...readKeptPicks(key), ...change };
  try {
    if (Object.values(picks).every((pick) => pick === undefined))
      localStore().removeItem(key);
    else
      localStore().setItem(
        key,
        JSON.stringify({ ...picks, savedAt: Date.now() }),
      );
  } catch {
    /* Storage can be full or turned off; the picks then last as long as the page does. */
  }
}

function forgetDraftPicks(draftKey: string) {
  const key = personalKey(PICKS_PREFIX, draftKey);
  if (!key) return;
  try {
    localStore().removeItem(key);
  } catch {
    /* Nothing was kept. */
  }
}

/**
 * A suggestion was sent from the box `draftKey` with what was picked there. The picks are spent,
 * unless the box holds a message of the person's own, which they stay with.
 */
export function spendDraftPicks(draftKey: string) {
  const saved = savedDraftKey(draftKey);
  if (saved && !readSavedDraft(saved)) forgetDraftPicks(draftKey);
}

function parsePicks(kept: Record<string, unknown>): DraftPicks {
  const picks: DraftPicks = {};
  if (isModelPick(kept.model)) picks.model = kept.model;
  if (isModelPick(kept.chosenBotModel))
    picks.chosenBotModel = kept.chosenBotModel;
  if (typeof kept.skipApprovals === "boolean")
    picks.skipApprovals = kept.skipApprovals;
  const to = kept.to as { botIds?: unknown; people?: unknown } | undefined;
  if (Array.isArray(to?.botIds) && Array.isArray(to.people))
    picks.to = {
      botIds: to.botIds.filter((id) => typeof id === "string"),
      people: to.people.filter((person) => typeof person?.email === "string"),
    };
  return picks;
}

function isModelPick(value: unknown): value is ConversationModelInput {
  if (!value || typeof value !== "object") return false;
  const pick = value as Record<string, unknown>;
  const named = (part: unknown) => part === null || typeof part === "string";
  return (
    named(pick.model) &&
    named(pick.effort) &&
    (pick.connection === undefined || named(pick.connection))
  );
}

function isEmptyDraft(draft: SavedDraft): boolean {
  const words = draft.segments.some((segment) =>
    segment.type === "chip" ? true : segment.text.trim().length > 0,
  );
  return !words && draft.staged.length === 0 && draft.heldFiles === 0;
}

/** What the once-a-visit sweep reads: drafts, their picks, and the records kept beside them. */
const sweeps: {
  prefix: string;
  read: (key: string) => unknown;
  done: boolean;
}[] = [
  { prefix: PREFIX, read: readSavedDraft, done: false },
  { prefix: PICKS_PREFIX, read: readKeptPicks, done: false },
];

/**
 * Once a visit, on the first box read or written: drop what nobody has come back to in a long while
 * (`keptTooLong`). A kind of record named later in the visit (`sweepWithDrafts`) is swept when it is.
 */
function forgetOldDrafts() {
  const due = sweeps.filter((sweep) => !sweep.done);
  if (due.length === 0) return;
  for (const sweep of due) sweep.done = true;
  try {
    // Every name first: a browser may number what is left anew as each one goes (Chromium does).
    const names: string[] = [];
    for (let index = 0; index < localStore().length; index++) {
      const name = localStore().key(index);
      if (name !== null) names.push(name);
    }
    for (const name of names)
      for (const sweep of due)
        if (name.startsWith(sweep.prefix)) sweep.read(name);
  } catch {
    /* Without storage nothing was kept. */
  }
}

/**
 * Whether any box this person keeps a draft for, in the organization they work in, holds files not
 * yet sent: files the server still holds for it, or files kept in this browser for a box with no
 * conversation yet. What the organization switch guards (organizations/switch-guard.ts), as the
 * design's switch checks every space's files and Home's.
 */
export function keptDraftsHoldFiles(now = Date.now()): boolean {
  const mine = personalKey(PREFIX, "");
  if (!mine) return false;
  try {
    const store = localStore();
    for (let index = store.length - 1; index >= 0; index--) {
      const name = store.key(index);
      if (!name?.startsWith(mine)) continue;
      const draft = readSavedDraft(name);
      if (!draft) continue;
      if (draft.heldFiles > 0) return true;
      if (draft.staged.some((file) => stillHeld(file, now))) return true;
    }
  } catch {
    /* Without storage nothing is kept, so nothing kept holds files. */
  }
  return false;
}

/** The stored file an attachment on the strip stands for, or undefined if it has none yet. */
export function toSavedStagedFile(
  attachment: Attachment,
  stagedAt: number,
): SavedStagedFile | undefined {
  const attachmentId = stagedRowId(attachment);
  const { source } = attachment;
  const pastedText = (
    attachment.metadata as { pastedText?: unknown } | undefined
  )?.pastedText;
  if (
    attachmentId === undefined ||
    attachment.status !== "ready" ||
    source.type !== "url"
  )
    return undefined;
  return {
    attachmentId,
    url: source.value,
    ...(source.mimeType ? { mimeType: source.mimeType } : {}),
    ...(attachment.filename ? { filename: attachment.filename } : {}),
    ...(attachment.size !== undefined ? { size: attachment.size } : {}),
    stagedAt,
    ...(typeof pastedText === "string" ? { pastedText } : {}),
  };
}

/** Whether the server can still be holding a file staged at `stagedAt`. */
export function stillHeld(file: SavedStagedFile, now = Date.now()): boolean {
  return now - file.stagedAt < STAGED_FILE_HELD_MS;
}

function parseDraft(value: unknown): SavedDraft | undefined {
  if (!value || typeof value !== "object") return undefined;
  const draft = value as Record<string, unknown>;
  if (
    !Array.isArray(draft.segments) ||
    !Array.isArray(draft.staged) ||
    typeof draft.savedAt !== "number"
  )
    return undefined;
  const segments = draft.segments.filter(isSegment);
  const staged = draft.staged.filter(isSavedStagedFile);
  return {
    segments,
    ...(typeof draft.uploadGroup === "string" && draft.uploadGroup
      ? { uploadGroup: draft.uploadGroup }
      : {}),
    staged,
    heldFiles: typeof draft.heldFiles === "number" ? draft.heldFiles : 0,
    savedAt: draft.savedAt,
  };
}

function isSegment(value: unknown): value is Segment {
  if (!value || typeof value !== "object") return false;
  const segment = value as Record<string, unknown>;
  if (segment.type === "text") return typeof segment.text === "string";
  return (
    segment.type === "chip" &&
    typeof segment.trigger === "string" &&
    typeof segment.value === "string" &&
    typeof segment.displayText === "string"
  );
}

function isSavedStagedFile(value: unknown): value is SavedStagedFile {
  if (!value || typeof value !== "object") return false;
  const file = value as Record<string, unknown>;
  return (
    typeof file.attachmentId === "string" &&
    file.attachmentId.length > 0 &&
    typeof file.url === "string" &&
    typeof file.stagedAt === "number"
  );
}

/*
 * HELD FILES: the bytes of files picked on a screen with no conversation yet. They cannot go in
 * `localStorage`, so this visit keeps them in memory and a reload reads them back from IndexedDB.
 * Either can be missing (a private window, a browser that refuses storage); the words still come
 * back, and the files are simply not offered again.
 */
const heldInMemory = new Map<string, File[]>();
const DATABASE = "openbot-composer-drafts";
const STORE = "held-files";

function openDatabase(): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") {
        resolve(undefined);
        return;
      }
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function inStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const database = await openDatabase();
  if (!database) return undefined;
  return new Promise((resolve) => {
    try {
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => {
        database.close();
        resolve(request.result);
      };
      transaction.onerror = () => {
        database.close();
        resolve(undefined);
      };
      transaction.onabort = () => {
        database.close();
        resolve(undefined);
      };
    } catch {
      database.close();
      resolve(undefined);
    }
  });
}

/**
 * A held file as IndexedDB keeps it: its bytes and what names them. Not the `File` itself, which
 * WebKit refuses to store in a private window, while it stores the bytes.
 */
type StoredFile = {
  name: string;
  type: string;
  lastModified: number;
  bytes: ArrayBuffer;
};

/** Each key's writes, one after another, so a slower earlier write never lands over a later one. */
const writes = new Map<string, Promise<unknown>>();

function inOrder(key: string, write: () => Promise<unknown>) {
  const next = (writes.get(key) ?? Promise.resolve()).then(write, write);
  writes.set(key, next);
  void next.finally(() => {
    if (writes.get(key) === next) writes.delete(key);
  });
}

/** Keep the held files of the draft under `key`; an empty list forgets them. */
export function saveHeldFiles(key: string, files: readonly File[]) {
  if (files.length === 0) {
    heldInMemory.delete(key);
    inOrder(key, () => inStore("readwrite", (store) => store.delete(key)));
    return;
  }
  heldInMemory.set(key, [...files]);
  inOrder(key, async () => {
    let stored: StoredFile[];
    try {
      stored = await Promise.all(
        files.map(async (file) => ({
          name: file.name,
          type: file.type,
          lastModified: file.lastModified,
          bytes: await file.arrayBuffer(),
        })),
      );
    } catch {
      return;
    }
    await inStore("readwrite", (store) => store.put(stored, key));
  });
}

/** The held files kept for `key`: this visit's when there are any, else the ones kept for a reload. */
export async function loadHeldFiles(key: string): Promise<File[]> {
  const remembered = heldInMemory.get(key);
  if (remembered) return remembered;
  await writes.get(key);
  const stored = await inStore<unknown>("readonly", (store) => store.get(key));
  if (!Array.isArray(stored)) return [];
  return stored.filter(isStoredFile).map(
    (file) =>
      new File([file.bytes], file.name, {
        type: file.type,
        lastModified: file.lastModified,
      }),
  );
}

function isStoredFile(value: unknown): value is StoredFile {
  if (!value || typeof value !== "object") return false;
  const file = value as Record<string, unknown>;
  return (
    typeof file.name === "string" &&
    typeof file.type === "string" &&
    typeof file.lastModified === "number" &&
    file.bytes instanceof ArrayBuffer
  );
}

/**
 * Forget every held file kept under a key `mine` says is one person's: on this device and in this
 * visit's memory (lib/auth/device-copies.ts, when another person is here).
 */
export async function forgetHeldFilesWhere(
  mine: (key: string) => boolean,
): Promise<void> {
  for (const key of [...heldInMemory.keys()])
    if (mine(key)) heldInMemory.delete(key);
  const keys = await inStore<IDBValidKey[]>("readonly", (store) =>
    store.getAllKeys(),
  );
  for (const key of keys ?? [])
    if (typeof key === "string" && mine(key))
      await inStore("readwrite", (store) => store.delete(key));
}

/** For a test: forget this visit's memory, as a reload would. */
export function forgetHeldFilesInMemory() {
  heldInMemory.clear();
}
keptByThePage(forgetHeldFilesInMemory);

/*
 * WHAT WAS TYPED WHILE A CONVERSATION WAS BEING MADE, HANDED ON TO THAT CONVERSATION'S BOX.
 *
 * A message sent from home opens the placeholder (`/start`), and a message sent from a new
 * conversation keeps that screen up, while the conversation is made. Both
 * boxes used to drop what was typed in that moment: the placeholder's was switched off, and the new
 * conversation's kept its words only in the box, which went with the screen. ChatGPT and Claude Code
 * keep the box live while the answer comes, and a message typed there waits in the box until the
 * person sends it. So a box with no conversation yet keeps what is typed after its send under a name
 * of its own (`followUpDraftKey`, or the placeholder's `start:` name), and once the conversation is
 * made that draft is handed on to it: the conversation's box takes it as it opens, words and files,
 * and nothing is sent until the person presses Send there.
 *
 * In memory, for this tab: a reload goes home or reopens the conversation, and either reads what is
 * kept under its own name.
 */

/** Where a keyless box keeps what is typed after its Send, while that Send is making the conversation. */
export function followUpDraftKey(draftKey: string): string {
  return `${draftKey}:then`;
}

/**
 * A box whose next words stay in that box (Home opening a main chat). Take both keys at Send:
 * by the time the person leaves, the active organization may already be a different one. If the
 * send was interrupted the later words and files go after the original ones, as on a failed Send.
 */
export function returnFollowUpTo(draftKey: string): () => void {
  const box = savedDraftKey(draftKey);
  const later = savedDraftKey(followUpDraftKey(draftKey));
  return () => {
    if (box && later && readSavedDraft(later)) carryDraft(later, box);
  };
}

/** The drafts handed on to each box, by the box's own name, waiting for that box to open. */
const handedOn = new Map<string, Set<string>>();

/**
 * Hand what is kept under `from` (a box's own name, as `draftKey`) on to the box named `to`, which
 * takes it the next time it opens (`takeHandedDrafts`), however long that is in this tab: somebody
 * who went elsewhere while the conversation was made finds it there when they open it.
 */
export function handDraftOn(from: string, to: string): void {
  const into = handedOn.get(to) ?? new Set<string>();
  into.add(from);
  handedOn.set(to, into);
}

/** Whether the draft `from` is waiting to be taken by the box it was handed on to. */
export function wasHandedOn(from: string): boolean {
  for (const froms of handedOn.values()) if (froms.has(from)) return true;
  return false;
}

/**
 * Move every draft handed on to the box `to` into its own, words after any it already holds and files
 * beside its own. Called as the box opens, before it reads its draft.
 */
export function takeHandedDrafts(to: string): void {
  const froms = handedOn.get(to);
  if (!froms) return;
  handedOn.delete(to);
  const toKey = savedDraftKey(to);
  if (!toKey) return;
  for (const from of froms) {
    const fromKey = savedDraftKey(from);
    if (fromKey) carryDraft(fromKey, toKey);
  }
}

/**
 * Take what a box keeps under `draftKey`, as plain words and the files held for it, and forget it:
 * for a screen that puts it back in another box as words handed in (`initialValue`).
 */
export async function takeDraft(
  draftKey: string,
): Promise<{ text: string; files: File[] }> {
  const key = savedDraftKey(draftKey);
  if (!key) return { text: "", files: [] };
  const draft = readSavedDraft(key);
  const files = draft && draft.heldFiles > 0 ? await loadHeldFiles(key) : [];
  forgetSavedDraft(draftKey);
  return {
    text: draft ? segmentsToPlainText(draft.segments).trim() : "",
    files,
  };
}

function carryDraft(fromKey: string, toKey: string) {
  const moving = readSavedDraft(fromKey);
  const files = heldInMemory.get(fromKey) ?? [];
  writeSavedDraft(fromKey, undefined);
  saveHeldFiles(fromKey, []);
  if (!moving) return;
  const there = readSavedDraft(toKey);
  const words = there?.segments.some((segment) =>
    segment.type === "chip" ? true : segment.text.trim().length > 0,
  );
  writeSavedDraft(toKey, {
    segments:
      there && words
        ? [...there.segments, { type: "text", text: " " }, ...moving.segments]
        : moving.segments,
    ...(there?.uploadGroup ? { uploadGroup: there.uploadGroup } : {}),
    staged: [...(there?.staged ?? []), ...moving.staged],
    heldFiles: (there?.heldFiles ?? 0) + files.length,
    savedAt: Date.now(),
  });
  if (files.length > 0)
    saveHeldFiles(toKey, [...(heldInMemory.get(toKey) ?? []), ...files]);
}
