/**
 * WHOSE THIS PAGE IS, AS EVERY REQUEST READS IT BEFORE IT GOES.
 *
 * Embedded, the host app can sign one person out and another in with no page load, and OpenBot
 * renews the session with the host's assertion, which names the new person (lib/embed/session.ts).
 * A request the last person's screen asked for, still waiting its turn or refused as their session
 * ran out, must never go out under the next person's session. So the one client (lib/client.ts)
 * reads three things here:
 *
 * - the page's person (`pagePerson`): the last person OpenBot answered as signed in here;
 * - the page's era (`pageEra`), moved on each time the page's person is forgotten
 *   (lib/auth/person-change.ts). A request notes it when it is asked for, and is not sent, nor sent
 *   again after a renewal, once it has moved;
 * - a hold (`holdSends`): from the moment a renewal trades the host's assertion until it is known
 *   whose the new session is, nothing else is sent. What waited goes once it is the same person, and
 *   is dropped, unsent, when it is another or it can't be told;
 * - whether it is still unknown (`whoUnconfirmed`): then each send asks again first, and is not sent
 *   while it still can't be told.
 *
 * No imports: the client reads it for every request, and must not load what reads people.
 */

let person: string | undefined;
let era = 0;
let holds = 0;
let dropWaiting = false;
let waiting: { go: () => void; drop: (error: NotSentError) => void }[] = [];

/**
 * A request not sent: it was asked for by a person who is no longer this page's, or while whose the
 * session is could not be told. The caller keeps what it would have sent (a message stays in its box).
 */
export class NotSentError extends Error {
  constructor(message = "Nothing was sent.") {
    super(message);
    this.name = "NotSentError";
  }
}

/** Who the page is for now: the last person OpenBot answered as signed in here, or undefined. */
export function pagePerson(): string | undefined {
  return person;
}

/** OpenBot answered `id` as the person signed in here. */
export function setPagePerson(id: string | undefined): void {
  person = id;
}

/** Moves on each time the page's person is forgotten (`personForgotten`). */
export function pageEra(): number {
  return era;
}

/** The page's person was forgotten (signed out, or another person is here): nobody's, in a new era. */
export function personForgotten(): void {
  era += 1;
  person = undefined;
  askAgain = undefined;
  for (const listener of eraListeners) listener();
}

const eraListeners = new Set<() => void>();

/** Told each time the page's era moves (`personForgotten`). Returns the way to stop. */
export function onEraChange(listener: () => void): () => void {
  eraListeners.add(listener);
  return () => eraListeners.delete(listener);
}

/**
 * Hold every send until the returned release is called. Released with `drop`, what waited is not
 * sent and fails with a {@link NotSentError}. A second call does nothing.
 */
export function holdSends(): (outcome?: "send" | "drop") => void {
  holds += 1;
  let released = false;
  return (outcome = "send") => {
    if (released) return;
    released = true;
    holds -= 1;
    if (outcome === "drop") dropWaiting = true;
    if (holds > 0) return;
    const ready = waiting;
    const drop = dropWaiting;
    waiting = [];
    dropWaiting = false;
    for (const entry of ready)
      if (drop) entry.drop(new NotSentError());
      else entry.go();
  };
}

/** The reads that find out whose a renewed session is: they go while sends are held. */
const checks = new WeakSet<AbortSignal>();

/** Marks the read of who is signed in that a hold waits on (`holdSends`), by its signal. */
export function checkingWho(signal: AbortSignal): AbortSignal {
  checks.add(signal);
  return signal;
}

/** Whether a request is the read a hold waits on (`checkingWho`): it waits for no hold, nor a place. */
export function isCheckingWho(signal: AbortSignal | null | undefined): boolean {
  return signal != null && checks.has(signal);
}

/** OpenBot never said whose the session is: asked again before the next send (`whoUnconfirmed`). */
let askAgain: (() => Promise<void>) | undefined;
let askingAgain: Promise<void> | undefined;

/**
 * A renewal's session whose person OpenBot never said, though asked a few times. Until it is known,
 * every send first asks again (`askAgain`, one at a time), and is not sent while it still can't be
 * told: the session may be another person's than the one who asked.
 */
export function whoUnconfirmed(ask: () => Promise<void>): void {
  askAgain = ask;
}

function stillUnconfirmed(): boolean {
  return askAgain !== undefined;
}

/** OpenBot said whose the session is: sends go again as they did. */
export function whoConfirmed(): void {
  askAgain = undefined;
}

/**
 * Resolves once nothing holds sends, whose the session is is known, and `askedIn` is still the
 * page's era. Otherwise it fails with a {@link NotSentError}, and the request is not sent.
 */
export async function clearToSend(askedIn: number): Promise<void> {
  if (holds > 0)
    await new Promise<void>((go, drop) => waiting.push({ go, drop }));
  if (askAgain) {
    const ask = askAgain;
    askingAgain ??= ask().finally(() => {
      askingAgain = undefined;
    });
    await askingAgain.catch(() => undefined);
    // Read afresh: the answer to asking again decides.
    if (stillUnconfirmed()) throw new NotSentError();
  }
  if (era !== askedIn) throw new NotSentError();
}

/** For the tests: a page just loaded, nobody's, nothing held. */
export function resetPagePersonForTests(): void {
  person = undefined;
  holds = 0;
  dropWaiting = false;
  askAgain = undefined;
  askingAgain = undefined;
  const ready = waiting;
  waiting = [];
  for (const entry of ready) entry.go();
}
