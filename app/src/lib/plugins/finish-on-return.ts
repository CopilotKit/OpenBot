import type { QueryClient } from "@tanstack/react-query";
import { VERIFIER_PATH } from "@/lib/auth/resume";
import { withClientName } from "@/lib/client";
import { desktopShell } from "@/lib/desktop/shell";
import { pluginKeys } from "./queries";

/**
 * Finish an app's consent at the verifier once OpenBot Desktop's window is back in front.
 *
 * Where each action is authorized on its own, a consent ends at the verifier, which checks that the
 * person finishing it is the one signed in. The window sends the consent to the person's default
 * browser, which is not signed in to the OpenBot on this computer: the server holds what that browser
 * brought back and sends it to the page that hands the person back to the window (`/desktop-return`).
 * So the window, which is signed in, asks the verifier itself when the person comes back to it, with
 * no handle of its own, and the server finishes the one it held.
 *
 * ASKED AGAIN AT EACH RETURN UNTIL THERE IS SOMETHING TO FINISH. The person may come back to the
 * window before they finish in their browser: to look at the conversation, to copy a code, or just by
 * clicking it. Asked then, the server holds nothing yet and answers that it was given nothing to
 * finish (`missing-handle`). The window used to ask once, on that first return, so when the person
 * did finish and the browser sent them back, nothing asked: the server held the return until it
 * expired, and the action was never authorized. The same early return OpenBot Desktop's confirm of a
 * connection already outlasts (`confirmOnReturn` in confirm-on-return.ts, Jerel, 8 Dec). So a return
 * that finds nothing held waits for the next one, for as long as the server holds a return
 * (`WAIT_MS`). Any other answer is the end of it, finished or refused.
 *
 * Not tied to the screen that started it, because the consent is still waiting to be finished if the
 * person has moved on. In a browser the consent comes back to the verifier itself, so nothing waits.
 */

/**
 * How long a consent is finished again at each return while the server has nothing to finish: the
 * fifteen minutes the server holds a browser's return for the window (`HELD_RETURN_TTL_MS`), after
 * which there is nothing left to finish.
 */
const WAIT_MS = 15 * 60_000;

/** The verifier's answer when it was handed nothing to finish: the server holds no return yet. */
const NOTHING_HELD = "missing-handle";

/** Until when a return asks the verifier. Zero when nothing waits. */
let until = 0;
/**
 * A screen that waits goes where the verifier sends the window once it has finished, as it did when
 * the window opened the verifier itself: the app's page, or the list with why it was refused.
 */
let follows = false;
/** The clients whose lists are read again once a consent was finished in the background. */
const clients = new Set<QueryClient>();

/**
 * For a screen the person pressed Authorize or Reconnect on: once finished, the window goes where the
 * verifier sends it, which says how it went.
 */
export function finishOnReturn(): void {
  if (!desktopShell()) return;
  follows = true;
  wait();
}

/**
 * For a consent started where the window must stay where it is: the card in a conversation
 * (`useConnectInNewTab`), which is in the middle of something. Once finished, the lists are read
 * again and say whether it was, and the window stays put.
 */
export function finishInBackground(queryClient: QueryClient): void {
  if (!desktopShell()) return;
  clients.add(queryClient);
  wait();
}

function wait(): void {
  until = Date.now() + WAIT_MS;
  window.removeEventListener("focus", onReturn);
  window.addEventListener("focus", onReturn);
}

function stop(): void {
  until = 0;
  follows = false;
  clients.clear();
  window.removeEventListener("focus", onReturn);
}

/** The verifier asked at the last return, while it is being asked. */
let round: Promise<void> | null = null;
/** The window was back in front again while it was. */
let returnedMeanwhile = false;

/**
 * The window is back in front: ask the verifier. A return while that is still being asked (the person
 * went back to the browser, finished and came back within a second) is not lost: the verifier is
 * asked once more when it is done, if it had nothing to finish.
 */
function onReturn(): void {
  if (round) {
    returnedMeanwhile = true;
    return;
  }
  round = finishHeld().finally(() => {
    round = null;
    const again = returnedMeanwhile;
    returnedMeanwhile = false;
    if (again && until > 0) onReturn();
  });
}

async function finishHeld(): Promise<void> {
  if (Date.now() > until) {
    stop();
    return;
  }
  const landed = await askVerifier();
  if (landed === "nothing-held" || landed === "unanswered") {
    // Read again all the same: a list that changed meanwhile is drawn now.
    await refresh();
    return;
  }
  const go = follows;
  const reading = [...clients];
  stop();
  if (go && landed) {
    window.location.href = landed;
    return;
  }
  await Promise.all(
    reading.map((client) =>
      client.invalidateQueries({ queryKey: pluginKeys.all }),
    ),
  );
}

async function refresh(): Promise<void> {
  await Promise.all(
    [...clients].map((client) =>
      client.invalidateQueries({ queryKey: pluginKeys.all }),
    ),
  );
}

/**
 * Ask the verifier, with the window's own credentials, and follow where it sends the window without
 * going there: the address says whether it had anything to finish. Where it lands, or `nothing-held`;
 * `unanswered` when it couldn't be asked; null when it answered with nowhere to go.
 */
async function askVerifier(): Promise<
  string | "nothing-held" | "unanswered" | null
> {
  let answer: Response;
  try {
    answer = await fetch(VERIFIER_PATH, {
      credentials: "same-origin",
      redirect: "follow",
      headers: withClientName(),
    });
  } catch {
    return "unanswered";
  }
  // A fetch's answer names the address it came from in full; anything else says nothing of it.
  let landed: URL;
  try {
    landed = new URL(answer.url);
  } catch {
    return null;
  }
  if (landed.searchParams.get("authorized") === NOTHING_HELD)
    return "nothing-held";
  return landed.pathname === VERIFIER_PATH ? null : landed.href;
}
