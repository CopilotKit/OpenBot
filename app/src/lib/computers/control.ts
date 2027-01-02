import {
  cancelComputerControl,
  getComputerControl,
  releaseComputerControl,
  requestComputerControl,
  sendComputerHumanInput,
  supplyComputerSecret,
  takeComputerControl,
} from "@/lib/api/generated/computers/computers";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { refusedAsSignedOut } from "@/lib/auth/signed-out";
import { ClientError } from "@/lib/client";
import type { Failure } from "@/lib/load-failure";

/**
 * Handing control of a Bot's computer to a person, and back.
 *
 * Plain functions rather than factories, and every one of them fails closed. Nothing here is cached:
 * who holds the wheel is a fact about this second, and a stale copy of it would be worse than no
 * copy — it would show somebody a screen they cannot drive, or let them think they can.
 *
 * The reads answer `null` on failure rather than throwing. A panel that cannot say who is driving
 * should say nothing, not tear down the screen the person is looking at.
 */

export type { ComputerControlState as ControlState } from "@openbot/shared/computer-control";

import type {
  ComputerControlState as ControlState,
  RequestHelpInput,
} from "@openbot/shared/computer-control";

/** A write's key: one per call, so a retry the network makes is the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** The control state a call answered, or nothing when it failed or answered something else. */
async function controlFrom(
  call: Promise<unknown>,
  onFailure?: (error: unknown) => void,
): Promise<ControlState | null> {
  const value: unknown = await call.catch((error: unknown) => {
    // A stopped read is the caller's to see; any other failure is no answer.
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    // Told why, so a poll waits on the app's one rule for it (lib/failure-wait.ts): a 429 is
    // asked again after its Retry-After, not on the poll's usual beat, and never taken as final.
    onFailure?.(error);
    return null;
  });
  if (!value || typeof value !== "object" || !("holder" in value)) return null;
  if (value.holder !== "bot" && value.holder !== "human") return null;
  return value as ControlState;
}

/**
 * The reason a request for the wheel gave, when the Bot raised it: what the Bot needs the person for. A person's own
 * take (`manual`) carries the app's own words for asking ("I want to take control of the browser."), and echoing them
 * back read as though the person had said them. Nothing then, and nothing for a request this state does not describe.
 */
export function botsReason(control: ControlState | null): string | undefined {
  return control?.request && control.request.source !== "manual"
    ? control.reason
    : undefined;
}

/**
 * What a person holding the wheel is told when the page in front of them asks for a passkey. It names no button: each
 * site has its own other ways to sign in, under its own words.
 */
export const PASSKEY_NOTICE =
  "This page asked for a passkey. A passkey on your own device can't be used here, so sign in another way if the page offers one, such as a password or a code.";

/**
 * The page asked for a passkey while this request was open (`request.passkey`): said to whoever holds the wheel, in
 * place of the reason, which asked for something the page has moved past. Nothing otherwise.
 */
export function passkeyNotice(
  control: ControlState | null,
): string | undefined {
  return control?.request?.passkey ? PASSKEY_NOTICE : undefined;
}

/**
 * What the person is asked for while the Bot waits for them to take the wheel: the Bot's reason, and when the page has
 * since asked for a passkey and the reason doesn't already say so, that too.
 */
export function waitingReason(
  control: ControlState | null,
): string | undefined {
  const reason = botsReason(control);
  if (!control?.request?.passkey || control.request.source === "passkey")
    return reason;
  return reason ? `${reason} ${PASSKEY_NOTICE}` : PASSKEY_NOTICE;
}

/**
 * Who has the wheel, or null when there is no answer. `onFailure` is told why a read got none (the
 * refusal, kept whole), so a caller that asks again waits on the app's one rule for it.
 */
export function readControl(
  computerId: string,
  requestId?: string,
  signal?: AbortSignal,
  onFailure?: (error: unknown) => void,
) {
  return controlFrom(
    getComputerControl(
      organizationId(),
      computerId,
      requestId ? { requestId } : undefined,
      signal ? { signal } : {},
    ),
    onFailure,
  );
}

/** A read of the wheel that answered "not found": the Bot is not one this person can use. */
export const BOT_GONE = "gone";

/** A read of the wheel that OpenBot refused with its own 401: nobody is signed in. */
export const SIGNED_OUT = "signed-out";

/**
 * Who is driving, for the poll: as `readControl`, and saying when the Bot itself is not there, or
 * when nobody is signed in.
 *
 * The API answers the read 404 when the Bot does not exist or is not this person's any more (a Bot
 * shared with a team they were taken out of), and 401 when the person was signed out (elsewhere, by
 * an admin, or their session ran out). Both are answers and not hiccups: asking again a second later
 * gets them again, for as long as the screen stays open. Only OpenBot's own 401 is signed out
 * (`refusedAsSignedOut`): a proxy's, or a hosted sign-in that needs renewing, is no answer.
 */
export async function readControlOrGone(
  computerId: string,
  signal?: AbortSignal,
  /** Told why a read that answered nothing failed, so its reader can wait the right time (`failure-wait.ts`). */
  failed?: (error: unknown) => void,
): Promise<ControlState | typeof BOT_GONE | typeof SIGNED_OUT | null> {
  let refusal: typeof BOT_GONE | typeof SIGNED_OUT | undefined;
  const control = await controlFrom(
    getComputerControl(
      organizationId(),
      computerId,
      undefined,
      signal ? { signal } : {},
    ).catch((error: unknown) => {
      if (error instanceof ClientError && error.status === 404)
        refusal = BOT_GONE;
      else if (refusedAsSignedOut(error)) refusal = SIGNED_OUT;
      else failed?.(error);
      throw error;
    }),
  );
  return refusal ?? control;
}

export async function takeControl(computerId: string, requestId?: string) {
  const id =
    requestId ??
    (
      await controlFrom(
        requestComputerControl(
          organizationId(),
          computerId,
          {
            reason: "I want to take control of the browser.",
            // A person's own take, so nothing shows its reason back to them as though the Bot had asked.
            source: "manual",
          } satisfies RequestHelpInput,
          once(),
        ),
      )
    )?.request?.id;
  return id
    ? controlFrom(
        takeComputerControl(
          organizationId(),
          computerId,
          { requestId: id },
          once(),
        ),
      )
    : null;
}

export function releaseControl(computerId: string, requestId: string) {
  return controlFrom(
    releaseComputerControl(organizationId(), computerId, { requestId }, once()),
  );
}

export function cancelControl(computerId: string, requestId: string) {
  return controlFrom(
    cancelComputerControl(organizationId(), computerId, { requestId }, once()),
  );
}

/**
 * Supply a secret synchronously and never echo the value back to the UI.
 *
 * The one call here that reports why it failed, because a person is waiting on the answer and a
 * silent failure would leave them typing into something that is not listening.
 */
export async function supplySecret(
  computerId: string,
  text: string,
): Promise<{ ok: boolean; error?: Failure }> {
  try {
    await supplyComputerSecret(organizationId(), computerId, { text }, once(), {
      fallback: "Couldn't type that into the page. Try again.",
    });
    return { ok: true };
  } catch (error) {
    // The server's refusal kept whole, so a hold is drawn calmly (`failureSaid`).
    return {
      ok: false,
      error:
        error instanceof ClientError
          ? error
          : { message: "Couldn't reach the Bot's computer. Try again." },
    };
  }
}

/**
 * Serializes human input requests without blocking the caller; ordering matters for typed secrets.
 */
let inputQueue: Promise<unknown> = Promise.resolve();

/**
 * Send one human input event. Returns immediately; delivery is ordered.
 */
export function sendHumanInput(
  computerId: string,
  kind: "click" | "type" | "key" | "scroll",
  body: Record<string, unknown>,
): void {
  inputQueue = inputQueue
    .then(() =>
      sendComputerHumanInput(organizationId(), computerId, kind, body, once()),
    )
    // Fire-and-forget: the user can see/retry input failures, while the input queue must keep moving.
    .catch(() => undefined);
}
