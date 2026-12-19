import type { Message } from "@ag-ui/core";
import { useEffect, useState } from "react";
import { keptReadsStore } from "@/lib/kept-reads-store";
import {
  currentOrganizationId,
  onOrganizationChange,
} from "@/lib/organizations/current";

/**
 * The conversations kept, so going back to one shows it at once.
 *
 * A conversation is drawn again from nothing each time somebody opens it: a new agent, a join of the
 * thread, then a read of its whole history, one after the other. Clicking between two conversations
 * showed an empty transcript, then every message sliding in again. What was on screen the last time
 * is kept here and drawn while that happens, and the history read replaces it when it comes in.
 *
 * ONLY A PICTURE, NEVER THE RECORD. Nothing kept here is sent anywhere or handed to the agent: the
 * join and the read still run on every visit, and what they bring is what the conversation holds.
 * What is kept can be a few seconds behind, for as long as that read takes.
 *
 * In memory for this page, and the person's RECENT conversations on this device too (see "ON THIS
 * DEVICE" below), so a reload or a restart of OpenBot Desktop opens them at once as well. Signing
 * out lets it all go; working in another organization lets go of what is in memory.
 */

/** How many conversations are kept. Opening one more lets go of the one opened longest ago. */
export const KEPT_TRANSCRIPTS = 20;

/**
 * A conversation larger than this, measured as the characters of its JSON, is not kept: about 50 MB.
 * Size comes from tool calls and their results, not from words: a conversation of 2,200 messages
 * with a few kilobytes per tool result is already 7 MB, and those long, tool-heavy conversations
 * are the slowest to load, so the ones most worth keeping. Measuring one this size takes about
 * 15 ms. Larger loads as it did before.
 */
export const KEPT_TRANSCRIPT_MAX_CHARACTERS = 50_000_000;

/**
 * Every kept conversation together stays under this, measured the same way: about 100 MB. A tab
 * full of large conversations lets the ones opened longest ago go, so what is kept never grows past
 * this however many are opened. Many small ones all fit; a few large ones take turns.
 */
export const KEPT_TRANSCRIPTS_MAX_CHARACTERS = 100_000_000;

/**
 * What was kept of a conversation: its messages, and how many of its stored messages could not be
 * read and so are not among them.
 *
 * THE COUNT IS KEPT WITH THE MESSAGES. A conversation opened again reads only what follows its newest
 * turn (`historyAnchor` in thread-messages.ts), which counts only the unreadable messages in that
 * part. One before it went uncounted, and the notice that says some messages couldn't be read went
 * away. Kept here, the read can tell such a conversation and read it whole instead.
 */
export type KeptTranscript = {
  messages: readonly Message[];
  /** Zero for an ordinary conversation, as in `StoredThread`. */
  unreadable: number;
  /**
   * Where the older messages begin, when what was kept is only the newest part of a long
   * conversation (`olderThan` in `StoredThread`), so the next opening still reads older pages from
   * there. Absent, what was kept goes back to the first message.
   */
  olderThan?: string;
};

/**
 * By thread id, the conversation opened longest ago first (a Map keeps the order of insertion), with
 * the size it was measured at.
 */
const kept = new Map<string, KeptTranscript & { characters: number }>();
let keptCharacters = 0;
/** The thread each conversation kept in memory is, so a deleted one is let go by its id. */
const threadOfChannel = new Map<string, string>();

/**
 * Which sign-in and organization the store is for: a new one each time it is all let go. A
 * conversation keeps on closing, and closing comes after the let-go that caused it (signing out
 * goes to the sign-in screen once the store is empty; a new organization's frame replaces the old
 * one after the change), so a conversation keeps only into the store it was opened in.
 */
let era = 0;

/** The store's current era, read by a conversation as it opens and handed back as it closes. */
export function transcriptEra(): number {
  return era;
}

function letGo(threadId: string): void {
  const entry = kept.get(threadId);
  if (entry === undefined) return;
  kept.delete(threadId);
  keptCharacters -= entry.characters;
}

/** Put a conversation in memory, the oldest let go past the budgets. */
function hold(
  threadId: string,
  entry: KeptTranscript & { characters: number },
): void {
  letGo(threadId);
  kept.set(threadId, entry);
  keptCharacters += entry.characters;
  for (const oldest of kept.keys()) {
    if (
      kept.size <= KEPT_TRANSCRIPTS &&
      keptCharacters <= KEPT_TRANSCRIPTS_MAX_CHARACTERS
    )
      break;
    letGo(oldest);
  }
}

/**
 * Keep what the conversation in `threadId` shows now, and how many of its messages could not be read
 * (`unreadable`, zero when not given). An empty transcript, or one too large, is not kept, and forgets
 * what was kept before, so an old picture never outlives a newer one. Nothing is kept when everything
 * has been let go since `openedIn` (see `era`).
 *
 * Kept on this device too when it is one of the person's recent conversations, and written there
 * only when it differs from the copy already there ({@link KEPT_ON_DEVICE_TOP}). A caller keeps a
 * conversation at rest, never while an answer streams in: on leaving it, and when a turn is over.
 */
export function keepTranscript(
  threadId: string,
  messages: readonly Message[],
  {
    openedIn = era,
    unreadable = 0,
    olderThan,
    channelId,
  }: {
    openedIn?: number;
    unreadable?: number;
    olderThan?: string;
    /** The conversation the thread is, so a deleted conversation's copy can be let go by its id. */
    channelId?: string;
  } = {},
): void {
  if (openedIn !== era) return;
  letGo(threadId);
  if (channelId !== undefined) threadOfChannel.set(channelId, threadId);
  if (messages.length === 0) {
    forgetOnDevice(threadId);
    return;
  }
  const serialized = JSON.stringify(messages);
  const characters = serialized.length;
  if (characters > KEPT_TRANSCRIPT_MAX_CHARACTERS) {
    forgetOnDevice(threadId);
    return;
  }
  hold(threadId, {
    messages: [...messages],
    unreadable,
    ...(olderThan !== undefined ? { olderThan } : {}),
    characters,
  });
  keepOnDevice(threadId, serialized, { unreadable, olderThan, channelId });
}

/** What was kept for `threadId`, or null. Asking counts as opening it, so it is kept longest. */
export function keptTranscript(threadId: string): KeptTranscript | null {
  const entry = kept.get(threadId);
  if (entry === undefined) return null;
  kept.delete(threadId);
  kept.set(threadId, entry);
  openedOnDevice(threadId);
  return {
    messages: entry.messages,
    unreadable: entry.unreadable,
    ...(entry.olderThan !== undefined ? { olderThan: entry.olderThan } : {}),
  };
}

/** Let every kept conversation go, and any still open with them: on signing out. */
export function forgetTranscripts(): void {
  kept.clear();
  threadOfChannel.clear();
  keptCharacters = 0;
  era += 1;
}

// Conversations belong to an organization; none is kept in memory across a change of the one worked
// in. What is on this device stays, under the organization it was kept in, for coming back to it.
onOrganizationChange(() => forgetTranscripts());

/*
 * ON THIS DEVICE. The person's recent conversations are kept in this browser's storage too, so a
 * reload, or OpenBot Desktop started again, opens one at once from the copy, and its history read
 * replaces the copy a moment later, as going back to one within a page always did. An older
 * conversation is read from the server as before.
 *
 * WHICH ARE RECENT. The 20 at the top of the person's list ({@link KEPT_ON_DEVICE_TOP}), and any
 * they opened in the last 7 days ({@link KEPT_ON_DEVICE_OPENED_MS}), within one size budget, the one
 * opened longest ago let go first. Only a conversation the person has opened here is ever kept:
 * nothing is read from the server to fill it. That is what the leaders keep (December 2026): Telegram
 * Web keeps the chats opened (github.com/Ajaxy/telegram-tt, src/config.ts and src/global/cache.ts),
 * Notion keeps "recently visited" pages for offline (notion.com/help/use-pages-offline), and Slack
 * starts from what it kept and drops a copy after 7 days
 * (slack.engineering/service-workers-at-slack-our-quest-for-faster-boot-times-and-offline-support).
 *
 * ONE ENTRY PER CONVERSATION, WRITTEN ONLY WHEN IT CHANGED. Claude Desktop keeps every conversation
 * in one entry and writes it whole on every change, about once a minute even idle
 * (github.com/anthropics/claude-code/issues/58799); lib/persisted-reads.ts tells how OpenBot Desktop
 * filled a disk the same way. So each conversation is an entry of its own, written only when what is
 * kept differs from the copy already there, and only at rest: a caller keeps a conversation when it
 * is left and when a turn is over, never while an answer streams in. A small index lists them.
 *
 * ONE PERSON'S OWN, IN INDEXEDDB. Under the person's id and the organization it was read in, in the
 * same store as the kept lists (lib/kept-reads-store.ts), so signing out wipes it with them
 * (`forgetPersistedReads`). Dropped on a new release (the buster) and past
 * {@link KEPT_ON_DEVICE_MAX_AGE_MS} unsaved. A conversation that is deleted, or that the person can no
 * longer open, never draws from it: the conversation's own read answers before it is drawn
 * (routes/_authed/_app/channel/$channelId.tsx), and its copy is let go then
 * ({@link forgetKeptConversation}).
 */

/** The conversations at the top of the person's list that are kept on this device. */
export const KEPT_ON_DEVICE_TOP = 20;

/** And any opened within this long, at least: 7 days. */
export const KEPT_ON_DEVICE_OPENED_MS = 7 * 24 * 60 * 60_000;

/** No copy is drawn that was last saved longer ago than this, wherever it is in the list: 30 days. */
export const KEPT_ON_DEVICE_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/**
 * A conversation larger than this, as the characters of its JSON, is kept in memory but not on this
 * device: about 10 MB, so a turn's end never writes more than that. A conversation of 2,200 messages
 * with tool results is about 7 MB, so the long, slow ones still fit.
 */
export const KEPT_ON_DEVICE_MAX_CHARACTERS = 10_000_000;

/**
 * Every conversation kept on this device together stays under this: about 50 MB. Past it the one
 * opened longest ago is let go first.
 */
export const KEPT_ON_DEVICE_TOTAL_CHARACTERS = 50_000_000;

/** How stale the record of when a conversation was opened may get before opening it writes it. */
const OPENED_WRITE_MS = 60 * 60_000;

/** The longest a conversation waits on this device's storage before it opens without the copy. */
export const KEPT_ON_DEVICE_WAIT_MS = 1_000;

/** One conversation kept on this device, as the index lists it. */
type DeviceEntry = {
  organization: string;
  threadId: string;
  channelId?: string;
  /** When the person last opened it here, to the hour. */
  openedAt: number;
  savedAt: number;
  characters: number;
  /** Its length and a hash of what was written, to tell an unchanged conversation from a new one. */
  signature: string;
};

/** What a kept conversation's entry holds besides its messages. */
type DeviceBody = {
  threadId: string;
  organization: string;
  buster: string;
  unreadable: number;
  olderThan?: string;
  messages: Message[];
};

/** The person whose conversations are kept on this device, while they are signed in. */
let device:
  | {
      person: string;
      prefix: string;
      buster: string;
      /** By {@link entryKey}. */
      index: Map<string, DeviceEntry>;
      /** The threads at the top of the person's list, by organization, as last read. */
      top: Map<string, Set<string>>;
      /** Every write, one after the other, so the index never loses one. */
      writes: Promise<void>;
    }
  | undefined;

/** Reads of a conversation's copy on their way, and the threads read already (none kept or kept). */
const loading = new Map<string, Promise<void>>();
const loaded = new Set<string>();

const organizationNow = () => currentOrganizationId() ?? "";
const entryKey = (organization: string, threadId: string) =>
  JSON.stringify([organization, threadId]);
const indexKey = (prefix: string, person: string) =>
  `${prefix}${person}:conversations`;
const bodyKey = (
  prefix: string,
  person: string,
  organization: string,
  threadId: string,
) =>
  `${prefix}${person}:conversation:${encodeURIComponent(organization)}:${encodeURIComponent(threadId)}`;

/** Its length and an FNV-1a hash: the same for the same text, and nearly never for another. */
function signatureOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/** Queue a write of the index or an entry after every write before it. Never rejects. */
function write(work: () => Promise<void>): void {
  const now = device;
  if (!now) return;
  now.writes = now.writes.then(work).catch(() => undefined);
}

function writeIndex(): void {
  const now = device;
  if (!now) return;
  const value = JSON.stringify({
    buster: now.buster,
    entries: [...now.index.values()],
  });
  write(async () => {
    // Signed out, or somebody else signed in, since: nothing of theirs is written back.
    if (device !== now) return;
    await keptReadsStore.setItem(indexKey(now.prefix, now.person), value);
  });
}

function removeBody(entry: DeviceEntry): void {
  const now = device;
  if (!now) return;
  write(async () => {
    if (device !== now) return;
    await keptReadsStore.removeItem(
      bodyKey(now.prefix, now.person, entry.organization, entry.threadId),
    );
  });
}

/** Whether a kept conversation is still one of the person's recent ones. */
function recent(entry: DeviceEntry, now: number): boolean {
  if (now - entry.savedAt > KEPT_ON_DEVICE_MAX_AGE_MS) return false;
  if (now - entry.openedAt <= KEPT_ON_DEVICE_OPENED_MS) return true;
  return device?.top.get(entry.organization)?.has(entry.threadId) === true;
}

/**
 * Let go of every kept conversation that is no longer recent, then, past the size budget, the ones
 * opened longest ago, never `keep`. Writes the index when anything went.
 */
function evict(keep?: string): boolean {
  const now = device;
  if (!now) return false;
  const at = Date.now();
  let changed = false;
  for (const [key, entry] of now.index)
    if (!recent(entry, at)) {
      now.index.delete(key);
      removeBody(entry);
      changed = true;
    }
  let total = 0;
  for (const entry of now.index.values()) total += entry.characters;
  const oldestFirst = [...now.index.entries()].sort(
    ([, one], [, other]) => one.openedAt - other.openedAt,
  );
  for (const [key, entry] of oldestFirst) {
    if (total <= KEPT_ON_DEVICE_TOTAL_CHARACTERS) break;
    if (key === keep) continue;
    now.index.delete(key);
    removeBody(entry);
    total -= entry.characters;
    changed = true;
  }
  return changed;
}

function keepOnDevice(
  threadId: string,
  serialized: string,
  {
    unreadable,
    olderThan,
    channelId,
  }: { unreadable: number; olderThan?: string; channelId?: string },
): void {
  const now = device;
  if (!now) return;
  if (serialized.length > KEPT_ON_DEVICE_MAX_CHARACTERS) {
    forgetOnDevice(threadId);
    return;
  }
  const organization = organizationNow();
  const key = entryKey(organization, threadId);
  const before = now.index.get(key);
  // What is written: the messages as they were measured, with the rest in front of them.
  const meta = JSON.stringify({
    threadId,
    organization,
    buster: now.buster,
    unreadable,
    ...(olderThan !== undefined ? { olderThan } : {}),
  });
  const body = `${meta.slice(0, -1)},"messages":${serialized}}`;
  const signature = signatureOf(body);
  // The same as the copy already there: nothing is written.
  if (before?.signature === signature) return;
  const at = Date.now();
  now.index.set(key, {
    organization,
    threadId,
    ...(channelId !== undefined
      ? { channelId }
      : before?.channelId !== undefined
        ? { channelId: before.channelId }
        : {}),
    openedAt: before?.openedAt ?? at,
    savedAt: at,
    characters: body.length,
    signature,
  });
  loaded.add(key);
  write(async () => {
    if (device !== now) return;
    await keptReadsStore.setItem(
      bodyKey(now.prefix, now.person, organization, threadId),
      body,
    );
  });
  evict(key);
  writeIndex();
}

function forgetOnDevice(threadId: string, organization = organizationNow()) {
  const now = device;
  if (!now) return;
  const key = entryKey(organization, threadId);
  const entry = now.index.get(key);
  if (!entry) return;
  now.index.delete(key);
  removeBody(entry);
  writeIndex();
}

/** Opened again: noted, to the hour, so a conversation in use stays among the recent ones. */
function openedOnDevice(threadId: string): void {
  const entry = device?.index.get(entryKey(organizationNow(), threadId));
  if (!entry) return;
  const at = Date.now();
  if (at - entry.openedAt < OPENED_WRITE_MS) return;
  entry.openedAt = at;
  writeIndex();
}

/**
 * Begin keeping `person`'s recent conversations on this device: the index of what is kept is read,
 * and a copy from another release or past its age is let go. A copy itself is read only when its
 * conversation opens ({@link loadKeptTranscript}). Never rejects.
 */
export async function restoreKeptTranscripts({
  person,
  prefix,
  buster,
}: {
  person: string;
  prefix: string;
  buster: string;
}): Promise<void> {
  if (device?.person === person) return;
  if (device) forgetTranscripts();
  stopKeepingTranscripts();
  const now: NonNullable<typeof device> = {
    person,
    prefix,
    buster,
    index: new Map(),
    top: new Map(),
    writes: Promise.resolve(),
  };
  device = now;
  let stored: { buster?: unknown; entries?: unknown } | undefined;
  try {
    const value = await keptReadsStore.getItem(indexKey(prefix, person));
    stored = value === null ? undefined : JSON.parse(value);
  } catch {
    stored = undefined;
  }
  if (device !== now || stored === undefined) return;
  const entries = Array.isArray(stored.entries)
    ? (stored.entries as DeviceEntry[]).filter(
        (entry) =>
          typeof entry?.threadId === "string" &&
          typeof entry.organization === "string" &&
          typeof entry.savedAt === "number" &&
          typeof entry.openedAt === "number" &&
          typeof entry.characters === "number" &&
          typeof entry.signature === "string",
      )
    : [];
  if (stored.buster !== buster) {
    // Another release kept these: its messages may be shaped otherwise. Every one is let go, once.
    for (const entry of entries) removeBody(entry);
    write(() => keptReadsStore.removeItem(indexKey(prefix, person)));
    return;
  }
  for (const entry of entries)
    now.index.set(entryKey(entry.organization, entry.threadId), entry);
  if (evict()) writeIndex();
}

/** Stop keeping anything on this device: signing out, before the store is wiped. */
export function stopKeepingTranscripts(): void {
  device = undefined;
  loading.clear();
  loaded.clear();
}

/**
 * The threads now at the top of the person's list, in the organization worked in, as the list is
 * read: a conversation kept only for being there, and not opened in the last 7 days, goes when it
 * leaves the top.
 */
export function topConversationsAre(threadIds: readonly string[]): void {
  const now = device;
  if (!now) return;
  const organization = organizationNow();
  const top = new Set(threadIds.slice(0, KEPT_ON_DEVICE_TOP));
  const before = now.top.get(organization);
  if (
    before &&
    before.size === top.size &&
    [...top].every((one) => before.has(one))
  )
    return;
  now.top.set(organization, top);
  if (evict()) writeIndex();
}

/** Whether `threadId`'s copy on this device has been read into memory, or there is none to read. */
export function keptTranscriptReady(threadId: string): boolean {
  if (kept.has(threadId)) return true;
  const key = entryKey(organizationNow(), threadId);
  return !device?.index.has(key) || loaded.has(key);
}

/**
 * Read `threadId`'s copy on this device into memory, so the conversation draws it the moment it
 * mounts. Once per thread; never rejects. A copy that can't be read, or isn't this release's, this
 * person's or this organization's, is let go and the conversation loads as one never kept.
 */
export function loadKeptTranscript(threadId: string): Promise<void> {
  const now = device;
  const organization = organizationNow();
  const key = entryKey(organization, threadId);
  if (!now || kept.has(threadId) || loaded.has(key)) return Promise.resolve();
  const entry = now.index.get(key);
  if (!entry) return Promise.resolve();
  const onItsWay = loading.get(key);
  if (onItsWay) return onItsWay;
  const openedIn = era;
  const read = (async () => {
    let body: DeviceBody | undefined;
    try {
      const value = await keptReadsStore.getItem(
        bodyKey(now.prefix, now.person, organization, threadId),
      );
      body = value === null ? undefined : (JSON.parse(value) as DeviceBody);
    } catch {
      body = undefined;
    }
    if (device !== now || openedIn !== era) return;
    loaded.add(key);
    if (
      !body ||
      body.threadId !== threadId ||
      body.organization !== organization ||
      body.buster !== now.buster ||
      !Array.isArray(body.messages) ||
      body.messages.length === 0
    ) {
      forgetOnDevice(threadId, organization);
      return;
    }
    // Kept in memory while it was being read: that one is newer.
    if (kept.has(threadId)) return;
    hold(threadId, {
      messages: body.messages,
      unreadable: typeof body.unreadable === "number" ? body.unreadable : 0,
      ...(typeof body.olderThan === "string"
        ? { olderThan: body.olderThan }
        : {}),
      characters: entry.characters,
    });
  })().finally(() => loading.delete(key));
  loading.set(key, read);
  return read;
}

/** Start reading the copy of the conversation `channelId` is, as its screen is asked for. */
export function warmKeptConversation(channelId: string): void {
  const organization = organizationNow();
  for (const entry of device?.index.values() ?? [])
    if (entry.organization === organization && entry.channelId === channelId) {
      void loadKeptTranscript(entry.threadId);
      return;
    }
}

/**
 * Let go of the conversation `channelId` is, in memory and on this device: it was deleted, or the
 * person can no longer open it.
 */
export function forgetKeptConversation(channelId: string): void {
  const threadId = threadOfChannel.get(channelId);
  if (threadId !== undefined) {
    letGo(threadId);
    forgetOnDevice(threadId);
  }
  const organization = organizationNow();
  for (const entry of [...(device?.index.values() ?? [])])
    if (entry.organization === organization && entry.channelId === channelId) {
      letGo(entry.threadId);
      forgetOnDevice(entry.threadId, organization);
    }
}

/**
 * Whether the conversation in `threadId` may be drawn: once its copy on this device is in memory, or
 * there is none, or after {@link KEPT_ON_DEVICE_WAIT_MS} however slow this device's storage is.
 */
export function useKeptTranscriptReady(threadId: string | undefined): boolean {
  const [ready, setReady] = useState<string | undefined>(() =>
    threadId === undefined || keptTranscriptReady(threadId)
      ? threadId
      : undefined,
  );
  const isReady =
    threadId === undefined ||
    ready === threadId ||
    keptTranscriptReady(threadId);
  useEffect(() => {
    if (threadId === undefined || isReady) return;
    let current = true;
    const done = () => {
      if (current) setReady(threadId);
    };
    const wait = setTimeout(done, KEPT_ON_DEVICE_WAIT_MS);
    void loadKeptTranscript(threadId).then(done);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [threadId, isReady]);
  return isReady;
}
