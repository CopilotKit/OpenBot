import type { ComposerDraft } from "@/components/channels/composer";
import type { Failure } from "@/lib/load-failure";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { keptByThePage } from "@/lib/page-memory";
import { personalKey, personalMemory } from "@/lib/personal-memory";

/**
 * A conversation that has been asked for and does not exist yet.
 *
 * Starting one from home used to keep the person on the composer until a Bot had been picked and the
 * channel created, and picking a Bot is a model call. So pressing send did nothing visible for
 * seconds. Now the placeholder at `/start/$startId` opens the moment send is pressed, showing the
 * message, and the work runs behind it; when the channel exists the placeholder is replaced by it.
 *
 * Module-level, like `stashFirstMessage`, and for the same reasons: it outlives the home page that
 * started it, it is never persisted (a reload of the placeholder finds nothing and goes home), and
 * it holds nothing a second tab would need.
 */
export type PendingStart = {
  text: string;
  /** The Bot the person named with `@`, when they did; null while one is still being picked. */
  agentId: string | null;
};

const pendingStarts = personalMemory<PendingStart>("openbot:pending-start:");

export function beginPendingStart(id: string, start: PendingStart): void {
  pendingStarts.set(id, start);
}

export function readPendingStart(id: string): PendingStart | null {
  return pendingStarts.get(id) ?? null;
}

export function endPendingStart(id: string): void {
  pendingStarts.delete(id);
}

/**
 * The Bot OpenBot picked for each start, by the placeholder's id, once it has picked.
 *
 * THE PLACEHOLDER FILLS IN THE BOT THE MOMENT IT IS KNOWN, NOT WHEN THE CONVERSATION OPENS. Picking
 * is one step of several before the conversation exists (its model pick saved, its files uploaded,
 * the conversation made), and until now the placeholder said "Picking a Bot" over a pulsing outline
 * of a Bot for all of them. Reported from dogfooding: that loading bar at the top was what made a
 * task feel slow to get going, while the message and "Thinking" under it were already there. Now the
 * top is empty until the Bot is known, then shows it, in place (`start.$startId.tsx`).
 *
 * Kept apart from `pendingStarts` and never deleted with it: the start forgets itself when it is
 * done, a beat before the placeholder is replaced, and the Bot must not go blank in that beat.
 */
const pickedBots = personalMemory<string>("openbot:picked-bot:");
const pickListeners = new Set<() => void>();

export function notePendingStartBot(id: string, agentId: string): void {
  pickedBots.set(id, agentId);
  for (const listener of pickListeners) listener();
}

export function pendingStartBot(id: string): string | null {
  return pickedBots.get(id) ?? null;
}

/** For `useSyncExternalStore`: told whenever a start's Bot is picked. */
export function onPendingStartBot(listener: () => void): () => void {
  pickListeners.add(listener);
  return () => {
    pickListeners.delete(listener);
  };
}

/**
 * The name the placeholder's message box keeps its words under (the composer's `draftKey`). The box
 * is live while the Bot is picked, and what is typed or attached there is handed on to the
 * conversation's box once it is made (`handDraftOn`), or put back in home's box with the message if
 * the start fails.
 */
export function startDraftKey(id: string): string {
  return `start:${id}`;
}

/** Where the placeholder for a pending start lives. */
export function pendingStartPath(id: string): string {
  return `/start/${id}`;
}

/**
 * The conversation each finished start became, by the placeholder's id.
 *
 * Somebody who leaves the placeholder while it is being made, and comes back to it (the browser's
 * Back button, mostly), is coming back to that conversation. The start has forgotten itself by
 * then, and a placeholder that knows nothing sends them home, to an empty composer, while the
 * conversation they asked for sits in the sidebar with their first message still waiting to go.
 * Kept for the life of the tab, like the pending starts: one id and one channel id per message
 * sent from home.
 */
const startedChannels = personalMemory<string>("openbot:started-channel:");

export function settlePendingStart(id: string, channelId: string): void {
  startedChannels.set(id, channelId);
}

export function startedChannelFor(id: string): string | null {
  return startedChannels.get(id) ?? null;
}

/**
 * A start that failed, waiting for the home composer to put its words back.
 *
 * The composer used to keep a failed draft in the box itself, with the reason under it. The box is
 * gone by the time a start fails behind its placeholder, so the words and the reason are kept here
 * for the next home page to take, once.
 */
export type FailedStart = {
  text: string;
  /**
   * Why it failed, kept whole rather than as its words: a start refused while OpenBot holds off for
   * now is said calmly under the box, not as a failure (lib/load-failure.tsx).
   */
  error: Failure;
  /**
   * What was thrown, so the home page says it as every send that failed says it (the app's notice,
   * with Try again where sending again can pass: components/channels/unsent-notice.tsx).
   */
  caught: unknown;
  /** The files the message carried, put back on the strip with its words. */
  files?: readonly File[];
  /**
   * A starter task's: its words were never in the box, so Try again sends them again itself. What the
   * home page's send takes (`send(draft, true, firstTaskRun)`).
   */
  again?: {
    readonly draft: ComposerDraft;
    readonly firstTaskRun?: FirstTaskRun;
  };
};

/**
 * The start that failed, with whose it is (`personalKey`): the person's words and files, taken back
 * only by a Home page of the same person in the same organization, never by anybody else signed in
 * on this tab after them.
 */
let failedStart: { failed: FailedStart; owner: string | undefined } | null =
  null;

const FAILED_START = "openbot:failed-start:";

/**
 * Home pages that are open while a start fails behind them.
 *
 * Somebody can go back to home before the start fails: home's own link, from the placeholder. That
 * home page took what was stashed when it mounted, which was nothing, and a failure after that has
 * no next home page to wait for. It is the page they are looking at, so it is told.
 */
const failedStartListeners = new Set<() => void>();

export function stashFailedStart(failed: FailedStart): void {
  failedStart = { failed, owner: personalKey(FAILED_START, "") };
  for (const listener of failedStartListeners) listener();
}

/** Called when a start fails; returns the unsubscribe. The listener takes the failure itself. */
export function onFailedStart(listener: () => void): () => void {
  failedStartListeners.add(listener);
  return () => {
    failedStartListeners.delete(listener);
  };
}

/** The start that failed, for the person signed in now, once; anybody else's stays where it is. */
export function takeFailedStart(): FailedStart | null {
  const kept = failedStart;
  if (!kept) return null;
  if (personalKey(FAILED_START, "") !== kept.owner) return null;
  failedStart = null;
  return kept.failed;
}

/*
 * WHAT A START LEFT IN THIS PAGE IS THE PERSON'S, AND GOES WITH THEM. The message a placeholder
 * shows, the Bot picked for it, the conversation it became and a start that failed all hold their
 * words or where they went: kept as theirs (`personalMemory`, and the failed start's owner), and
 * forgotten with everything else the page keeps, as a sign-out forgets it, so the next person on this
 * tab never opens them from the browser's history.
 */
keptByThePage(() => {
  failedStart = null;
});
