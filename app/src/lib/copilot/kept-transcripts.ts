import type { Message } from "@ag-ui/core";
import { onOrganizationChange } from "@/lib/organizations/current";

/**
 * The conversations kept in memory, so going back to one shows it at once.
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
 * In memory only, for this page: a reload starts with nothing kept, and nothing of a conversation is
 * left on the computer. Signing out or working in another organization lets it all go.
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

/**
 * Keep what the conversation in `threadId` shows now, and how many of its messages could not be read
 * (`unreadable`, zero when not given). An empty transcript, or one too large, is not kept, and forgets
 * what was kept before, so an old picture never outlives a newer one. Nothing is kept when everything
 * has been let go since `openedIn` (see `era`).
 */
export function keepTranscript(
  threadId: string,
  messages: readonly Message[],
  {
    openedIn = era,
    unreadable = 0,
    olderThan,
  }: { openedIn?: number; unreadable?: number; olderThan?: string } = {},
): void {
  if (openedIn !== era) return;
  letGo(threadId);
  if (messages.length === 0) return;
  const characters = JSON.stringify(messages).length;
  if (characters > KEPT_TRANSCRIPT_MAX_CHARACTERS) return;
  kept.set(threadId, {
    messages: [...messages],
    unreadable,
    ...(olderThan !== undefined ? { olderThan } : {}),
    characters,
  });
  keptCharacters += characters;
  for (const oldest of kept.keys()) {
    if (
      kept.size <= KEPT_TRANSCRIPTS &&
      keptCharacters <= KEPT_TRANSCRIPTS_MAX_CHARACTERS
    )
      break;
    letGo(oldest);
  }
}

/** What was kept for `threadId`, or null. Asking counts as opening it, so it is kept longest. */
export function keptTranscript(threadId: string): KeptTranscript | null {
  const entry = kept.get(threadId);
  if (entry === undefined) return null;
  kept.delete(threadId);
  kept.set(threadId, entry);
  return {
    messages: entry.messages,
    unreadable: entry.unreadable,
    ...(entry.olderThan !== undefined ? { olderThan: entry.olderThan } : {}),
  };
}

/** Let every kept conversation go, and any still open with them: on signing out. */
export function forgetTranscripts(): void {
  kept.clear();
  keptCharacters = 0;
  era += 1;
}

// Conversations belong to an organization; none is kept across a change of the one worked in.
onOrganizationChange(() => forgetTranscripts());
