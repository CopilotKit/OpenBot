/**
 * What a screen says when a read failed.
 *
 * A screen names what it couldn't load in its own sentence ("Couldn't load your routines. Try again in
 * a moment."), which is right for a server that broke: the reason is OpenBot's, and the person only
 * needs to know what is missing. A 503 that carries a sentence AND says when to ask again
 * (`Retry-After`) is different. It is OpenBot saying why it is holding off for now ("OpenBot is moving
 * this organization. Try again in a moment."), and that sentence is the one to read. Memory showed it
 * and Routines didn't, because Memory drew the error's own message and Routines drew its own words.
 * Every screen asks here instead.
 *
 * Only with `Retry-After`: a 503 without one is something that broke or isn't there (a proxy, a
 * service OpenBot depends on, "Service unavailable."), and the screen's own sentence says it better.
 *
 * Such a 503 is asked again by itself after its `Retry-After`, and again after each refusal while the
 * hold lasts (query-client.ts), so the screen fills in when OpenBot is back without the person doing
 * anything.
 *
 * AND IT IS NOT DRAWN AS A FAILURE. The app keeps the destructive red for what failed or deletes. A
 * move or a brief outage is neither: it is temporary, and OpenBot is already waiting it out. So the
 * server's sentence comes back as muted text (`data-held`), which wins over the red of the line the
 * screen drew it in. The screen's own sentence keeps the screen's own look.
 *
 * TOO MANY REQUESTS IS THE SAME KIND OF ANSWER. The server limits how much one person, key or
 * organization asks of it at once, and over the limit answers 429 with a sentence and `Retry-After`.
 * Nothing broke: the request is to be made again a little later. A read refused 429 is asked again by
 * itself, quietly, and keeps what it showed (query-client.ts). Should a screen still have to say
 * something, or a press be refused, it is this calm sentence, never "Couldn't load" in red.
 */
import { NOT_DONE, pressSentence } from "@openbot/shared/unsent-words";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import { ClientError, NoAnswerError } from "@/lib/client";
import { DesignUnknownError } from "@/lib/deployment/design-unknown";
import { pageSurface } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";

export { NOT_DONE };

/** A press's own sentence for a refusal `failureOf` kept whole, for {@link pressWords} to say. */
const PRESS_OWN = new WeakMap<ClientError, string>();

/**
 * THE WORDS A FAILED PRESS SAYS, by the rule every send and every press shares
 * (`pressSentence`, shared/unsent-words.ts): the server's own sentence for a refusal it wrote one
 * for (4xx, 503, or an outside service's refusal passed on as 502); the press's `own` sentence, else
 * "Something went wrong.", for OpenBot failing itself (a 401, a 500, a 504), whatever text came with
 * it; the connection, for a
 * press nothing answered, worded for OpenBot Desktop there. A failure that never was OpenBot's answer
 * (the app's own, such as a file it couldn't read) keeps its own words.
 *
 * Found beside the sends' fix: a connector page's press that the server failed with a 500 said the server's
 * own error text, because every press drew the error's own words (`failureSaid`), and only sends and
 * answers were held to the rule.
 */
export function pressWords(error: unknown, own?: string): string {
  if (error instanceof NoAnswerError)
    return pressSentence({ reached: false }, pageSurface());
  if (error instanceof ClientError)
    return pressSentence(
      {
        reached: true,
        status: error.status,
        ...(error.said ? { said: error.said } : {}),
      },
      pageSurface(),
      // The screen's sentence (given here, or kept by `failureOf`), else the request's own (its
      // `fallback`), which are the app's words.
      own ??
        PRESS_OWN.get(error) ??
        error.fallback ??
        (error.said === undefined ? error.message : undefined),
    );
  if (error instanceof Error && error.message) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message
  )
    return error.message;
  return own ?? NOT_DONE;
}

/**
 * The same words as plain text for a place that takes a string (a toast's title): a support
 * session's refusal and a hold's sentence as {@link loadFailureText} says them, else
 * {@link pressWords}.
 */
export function failureWords(error: unknown, own?: string): string {
  return loadFailureText(error, pressWords(error, own));
}

/** The status the server answers with when it is asked more than it takes from one person at once. */
export const TOO_MANY_REQUESTS = 429;

/**
 * What a person reads for a 429 that came without a sentence of its own (a proxy's). The server's own
 * sentence is said when it sent one.
 */
export const BUSY = "OpenBot is busy right now. Try again in a moment.";

/** How long a 429 that didn't say (`Retry-After`) is waited out before asking again. */
const BUSY_WAIT_MS = 5_000;
/** The soonest anything refused 429 is asked again, whatever `Retry-After` said: never back to back. */
const BUSY_SOONEST_MS = 1_000;

/** Whether `error` is the server saying it has been asked too much for now (429). */
export function tooManyRequests(error: unknown): error is ClientError {
  return error instanceof ClientError && error.status === TOO_MANY_REQUESTS;
}

/**
 * How long a read with nothing to show yet is asked again quietly after its first 429, before the
 * screen may say, calmly, that OpenBot is busy. A read that has something to show keeps showing it,
 * and is asked again quietly for as long as it is refused (query-client.ts).
 */
export const QUIET_WHILE_BUSY_MS = 30_000;

/**
 * A query's `meta` that says other reads wait on it (the one read of the deployment every answer is
 * taken from, lib/deployment/queries.ts): refused 429, it is asked again quietly for as long as it
 * is refused, and each read waiting on it says OpenBot is busy in its own time.
 */
export const READ_FOR_OTHERS = { readForOthers: true } as const;

/** Whether a query's `meta` says other reads wait on it ({@link READ_FOR_OTHERS}). */
export function readForOthers(meta: Record<string, unknown> | undefined) {
  return meta?.readForOthers === true;
}

/**
 * The server's own sentence when `error` is a 503 that carries one and a `Retry-After`, or a 429
 * (its sentence, or {@link BUSY} when it sent none).
 *
 * Or, when `error` was thrown because of one (its `cause`), the error's own longer sentence that
 * folds it in: "It's saved on the Routines page, but it didn't start. OpenBot is moving this
 * organization. Try again in a moment." is still OpenBot holding off, so it is drawn calmly too.
 */
export function unavailableSaid(error: unknown): string | undefined {
  /*
   * The design couldn't be read, with no answer kept (lib/deployment/design-unknown.ts): OpenBot
   * holding off too, whatever the read's own failure was, so the page waits it out and asks again
   * rather than draw either design. The server's own sentence, when its 503 sent one.
   */
  if (error instanceof DesignUnknownError)
    return unavailableSaid(error.cause) ?? error.message;
  if (tooManyRequests(error)) return error.said ?? BUSY;
  if (
    error instanceof ClientError &&
    error.status === 503 &&
    error.retryAfterMs !== undefined
  )
    return error.said;
  return error instanceof Error &&
    !(error instanceof ClientError) &&
    error.message &&
    error.cause instanceof ClientError &&
    unavailableSaid(error.cause) !== undefined
    ? error.message
    : undefined;
}

/** Whether `failed` (or one of several reads) is OpenBot holding off for now, not a failure. */
export function isHeld(failed: unknown | readonly unknown[]): boolean {
  return heldSaid(failed) !== undefined;
}

/**
 * A failure said in a box of its own, above or beside what it is about: the box the app draws in
 * red for what failed, and in the muted colours of a notice for OpenBot holding off (a move, or a
 * database briefly out of reach). A box drawn by hand around {@link failureSaid} kept its red border
 * and fill around calm words (Admin, Computers). Nothing when there is no error.
 *
 * `own` is the screen's own sentence for a real failure; without it the error's own words are said.
 */
export function FailureNotice({
  error,
  own,
  className,
}: {
  error: unknown;
  own?: string;
  className?: string;
}): ReactNode {
  if (!error) return null;
  const held = isHeld(error);
  const words = own ?? pressWords(error);
  return (
    <p
      className={cn(
        "rounded-md border px-3 py-2 text-sm",
        held
          ? "border-border bg-muted/40 text-muted-foreground"
          : ["border-destructive/40", statusFill.destructive],
        className,
      )}
      data-held={held ? "" : undefined}
      role="alert"
    >
      {loadFailure(error, words)}
    </p>
  );
}

/**
 * OPENBOT HOLDING OFF, SAID CALMLY, WITH ITS OWN TRY AGAIN. Every place a refusal that means "not
 * now" (busy, 429; or a hold that says when to ask again) can land on, in place of what it would
 * draw for a failure: the server's own sentence in muted type, as news (a status, never an alert),
 * and Try again, which asks once more. Nothing when `error` is not such a refusal: the place draws its
 * failure as it always did.
 *
 * As Claude and ChatGPT do: Claude's capacity message is "not an outage" and says to try again soon;
 * ChatGPT's voice says Voice is temporarily unavailable and to start it again. Neither ends on red.
 */
export function HeldNotice({
  error,
  onTryAgain,
  className,
}: {
  error: unknown;
  onTryAgain: () => void;
  className?: string;
}): ReactNode {
  const said = unavailableSaid(error);
  if (said === undefined) return null;
  return (
    <div
      aria-live="polite"
      className={cn(
        "flex flex-col items-center gap-2 text-center text-muted-foreground text-sm",
        className,
      )}
      data-held=""
      role="status"
    >
      <p>{said}</p>
      <Button onClick={onTryAgain} size="sm" type="button" variant="outline">
        Try again
      </Button>
    </div>
  );
}

/** The refusal a support session gets for something support can never do. */
export const SUPPORT_SESSION_REFUSED = "SUPPORT_SESSION_REFUSED";

/** What that refusal says when the server sent no sentence of its own. */
const SUPPORT_REFUSED_FALLBACK =
  "A support session can't open conversations, credentials or traces, or change support access.";

/**
 * The server's own sentence when `error` is a support session refused something support can never
 * do (403 SUPPORT_SESSION_REFUSED), or undefined for anything else.
 *
 * WHY HERE. Support staff in a support session meet this on any screen that reads what they can't
 * see: a conversation, a credential, a trace. Each screen's own "Couldn't load…" would tell them
 * something broke, and some screens drew nothing at all. So every screen's failure line, and the
 * error page, says the server's reason in its place: one rule, not one fix per screen.
 */
export function supportRefusalSaid(error: unknown): string | undefined {
  if (!(error instanceof ClientError) || error.code !== SUPPORT_SESSION_REFUSED)
    return undefined;
  return error.said ?? SUPPORT_REFUSED_FALLBACK;
}

/** The support refusal's sentence for the first of `failed` that is one, if any is. */
function refusedSaid(failed: unknown | readonly unknown[]): string | undefined {
  const errors: readonly unknown[] = Array.isArray(failed) ? failed : [failed];
  for (const error of errors) {
    const said = supportRefusalSaid(error);
    if (said) return said;
  }
  return undefined;
}

/** The server's own sentence for the first of `failed` that is such a 503, if any is. */
function heldSaid(failed: unknown | readonly unknown[]): string | undefined {
  const errors: readonly unknown[] = Array.isArray(failed) ? failed : [failed];
  for (const error of errors) {
    const said = unavailableSaid(error);
    if (said) return said;
  }
  return undefined;
}

/**
 * What a screen shows for a failed read: a support session's refusal in the server's words
 * ({@link supportRefusalSaid}); the server's own sentence for a 503 that carries one and a
 * `Retry-After`, drawn calm and muted; and `own` otherwise, in the screen's look. Given several reads,
 * the first such refusal or 503 speaks for them all.
 */
export function loadFailure(
  failed: unknown | readonly unknown[],
  own: string,
): ReactNode {
  const refused = refusedSaid(failed);
  if (refused !== undefined) return refused;
  const said = heldSaid(failed);
  return said === undefined ? (
    own
  ) : (
    <span className="text-muted-foreground" data-held="">
      {said}
    </span>
  );
}

/**
 * What a place that says a failure in the error's own words (`{error.message}`) draws instead: the
 * words the press rule picks ({@link pressWords}: the server's sentence for a refusal, never its
 * text for its own failure), in the place's own look, and the server's sentence drawn calm for a
 * 503 that says when to come back, as {@link loadFailure} does. Every failure the app draws goes
 * through here, so no page can draw a move or a brief outage as a failure, nor a 500's text
 * (failure-said.test.ts holds the app to it). `own` is the press's own sentence for OpenBot failing
 * it ("Couldn't save the Bot. Try again."). Nothing when there is no error.
 */
export function failureSaid(
  error: { readonly message: string } | null | undefined,
  own?: string,
): ReactNode {
  return error ? loadFailure(error, pressWords(error, own)) : null;
}

/**
 * A failure kept to be drawn later through {@link failureSaid}: what a press that failed keeps in its
 * state, in place of the words alone.
 *
 * A press (export the audit log, add someone to a team, create a Bot) used to keep only the error's
 * words in its state and draw them in red later. The words alone can't say whether
 * they were a hold's, so a move or a brief outage was drawn as a failure. Kept as one of these, the
 * server's own refusal is kept whole and `failureSaid` draws it calmly; anything else draws as before.
 */
export type Failure = { readonly message: string };

/**
 * What a press keeps when it fails: the error itself, so `failureSaid` can tell a hold from a
 * failure and draw the press rule's words for it ({@link pressWords}), with `otherwise` kept as the
 * press's own sentence for OpenBot failing the press itself (a 500), whose text is never said; or
 * `otherwise` alone when what was thrown isn't an error with words of its own.
 */
export function failureOf(thrown: unknown, otherwise: string): Failure {
  // Kept whole, so what reads its status still can (an approval's answer line), with the press's
  // own sentence beside it for the words.
  if (thrown instanceof ClientError) {
    PRESS_OWN.set(thrown, otherwise);
    return thrown;
  }
  return thrown instanceof Error && thrown.message
    ? thrown
    : { message: otherwise };
}

/**
 * What a press keeps when it fails and says so in its own sentence: the server's refusal, kept whole,
 * when it is a hold (to be drawn calmly), and `own` for anything else.
 */
export function failureInstead(thrown: unknown, own: string): Failure {
  return unavailableSaid(thrown) === undefined
    ? { message: own }
    : (thrown as ClientError);
}

/** A toast's type for `error`: a hold is told calmly, as news, and only a failure as an error. */
export function failureToastType(error: unknown): "error" | "info" {
  return unavailableSaid(error) === undefined ? "error" : "info";
}

/**
 * The same choice as {@link loadFailure}, as plain words, for a place that takes a string (a title,
 * a prop typed `string`). A place that draws it should draw a held 503 calmly too.
 */
export function loadFailureText(
  failed: unknown | readonly unknown[],
  own: string,
): string {
  return refusedSaid(failed) ?? heldSaid(failed) ?? own;
}

/**
 * How long to wait before asking again, when the refusal is a 503 that said (`Retry-After`): the
 * read is then asked again by itself after that long, each time it is refused, and not retried at
 * once before. A 429 always says to wait: its `Retry-After`, a second at the soonest, or a few
 * seconds when it didn't say (a refused run, whose headers the runtime's client drops).
 */
export function askAgainAfterMs(error: unknown): number | undefined {
  // The server's own wait when it said one, else the design read's own, doubling (design-unknown.ts).
  if (error instanceof DesignUnknownError)
    return askAgainAfterMs(error.cause) ?? error.retryAfterMs;
  if (tooManyRequests(error))
    return Math.max(error.retryAfterMs ?? BUSY_WAIT_MS, BUSY_SOONEST_MS);
  return error instanceof ClientError && error.status === 503
    ? error.retryAfterMs
    : undefined;
}
