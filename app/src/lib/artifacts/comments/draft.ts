import { useCallback, useSyncExternalStore } from "react";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * AN UNSENT COMMENT, KEPT PER ARTIFACT IN THIS BROWSER.
 *
 * The viewer's tabs draw only the one that is open (Base UI's `Tabs.Panel` unmounts the others), and
 * full screen draws the comments twice, a tab for a narrow window and a column beside the artifact
 * for a wide one. A comment box that held its words itself lost them the moment somebody looked at
 * Preview and came back, when the window crossed that width, when the panel closed, and on a reload.
 *
 * So the words live here, under the organization, the person and what they are written to (an
 * artifact's new comment, or a reply to one thread), as the chat composer keeps an unsent message
 * per conversation (components/channels/composer/saved-draft.ts). Every box for the same target
 * shows the same words, and a box drawn again finds them. Sending empties it. Nothing here talks
 * to the server.
 */

const PREFIX = "openbot:comment-draft:";

/** A draft nobody has come back to for this long is dropped, as the chat composer's are. */
const FORGOTTEN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** What a new comment on an artifact is written to. */
export const newCommentDraft = (artifactId: string) => `${artifactId}:new`;
/** What a reply to one of an artifact's threads is written to. */
export const replyDraft = (artifactId: string, threadId: string) =>
  `${artifactId}:reply:${threadId}`;

/**
 * Where the draft for `target` is kept: this person's in this organization, or, until both are
 * known, a name for this visit only, which is never written to storage, since a draft is
 * somebody's and is never kept where another person could open it.
 */
function draftName(target: string): { name: string; kept: boolean } {
  const organization = currentOrganizationId();
  const person = queryClient.getQueryData<AuthenticatedUser>(
    authKeys.currentUser(),
  )?.id;
  if (!organization || !person)
    return { name: `${PREFIX}visit:${target}`, kept: false };
  return {
    name: `${PREFIX}${encodeURIComponent(organization)}:${encodeURIComponent(person)}:${encodeURIComponent(target)}`,
    kept: true,
  };
}

/** This visit's words by name, read from storage once and then held here. */
const inMemory = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

function readStored(name: string): string {
  try {
    const raw = window.localStorage.getItem(name);
    if (!raw) return "";
    const kept = JSON.parse(raw) as { body?: unknown; savedAt?: unknown };
    if (
      typeof kept.body !== "string" ||
      typeof kept.savedAt !== "number" ||
      Date.now() - kept.savedAt > FORGOTTEN_AFTER_MS
    ) {
      window.localStorage.removeItem(name);
      return "";
    }
    return kept.body;
  } catch {
    return "";
  }
}

function read(target: string): string {
  const { name, kept } = draftName(target);
  const held = inMemory.get(name);
  if (held !== undefined) return held;
  const body = kept ? readStored(name) : "";
  inMemory.set(name, body);
  return body;
}

function tell(name: string) {
  for (const listener of [...(listeners.get(name) ?? [])]) listener();
}

/** Keep `body` as what is written to `target`; nothing but spaces forgets it. */
export function writeCommentDraft(target: string, body: string) {
  const { name, kept } = draftName(target);
  inMemory.set(name, body);
  if (kept) {
    try {
      if (body.trim() === "") window.localStorage.removeItem(name);
      else {
        window.localStorage.setItem(
          name,
          JSON.stringify({ body, savedAt: Date.now() }),
        );
        forgetOldDrafts();
      }
    } catch {
      /* Storage can be full or turned off; the words then last as long as the page. */
    }
  }
  tell(name);
}

/** Forget what is written to `target`, as a sent comment or a cancelled reply does. */
export function forgetCommentDraft(target: string) {
  writeCommentDraft(target, "");
}

let swept = false;
/** Once a visit: drop drafts nobody has come back to in a long while. */
function forgetOldDrafts() {
  if (swept) return;
  swept = true;
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index--) {
      const name = window.localStorage.key(index);
      if (name?.startsWith(PREFIX)) readStored(name);
    }
  } catch {
    /* Nothing to sweep. */
  }
}

let hearingOtherWindows = false;
/** Another window of the app (OpenBot Desktop opens several) wrote a draft: read it again. */
function hearOtherWindows() {
  if (hearingOtherWindows || typeof window === "undefined") return;
  hearingOtherWindows = true;
  window.addEventListener("storage", (event) => {
    if (event.key === null) {
      inMemory.clear();
      for (const name of listeners.keys()) tell(name);
      return;
    }
    if (!event.key.startsWith(PREFIX)) return;
    inMemory.delete(event.key);
    tell(event.key);
  });
}

function subscribe(target: string, listener: () => void) {
  const { name } = draftName(target);
  hearOtherWindows();
  const set = listeners.get(name) ?? new Set();
  set.add(listener);
  listeners.set(name, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(name);
  };
}

/**
 * The words written to `target` so far, and how to change them: the same in every box for that
 * target, and still there when a box is drawn again.
 */
export function useCommentDraft(
  target: string,
): [string, (body: string) => void] {
  const body = useSyncExternalStore(
    useCallback(
      (listener: () => void) => subscribe(target, listener),
      [target],
    ),
    () => read(target),
    () => "",
  );
  const write = useCallback(
    (next: string) => writeCommentDraft(target, next),
    [target],
  );
  return [body, write];
}

/** For a test: forget this visit's memory, as a reload would. Storage is left as it is. */
export function forgetCommentDraftsInMemory() {
  inMemory.clear();
}
