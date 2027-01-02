import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { ToolLine } from "@/components/channels/tool-line";
import { IconLock } from "@/components/icons";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { waitAfterFailure } from "@/lib/failure-wait";
import { onPrivateSignInAsked } from "@/lib/passwords/form-asked";
import { readSignIn, requestSignIn } from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  passwordKeys,
  pendingSignInRequestsQueryOptions,
} from "@/lib/passwords/queries";
import { type ToolCallContext, useBotOfCall } from "./active-bot";
import { isWaitingForPerson } from "./approval-context";
import { useFrontendTool } from "./approval-tools";
import { type OfferRule, useOfferedTo } from "./bot-offer";
import { offeredBrowser } from "./computer-available";

/** How long the open chat waits for the person to answer. The server's request lasts as long. */
const WAIT_MS = 15 * 60_000;
const POLL_MS = 1_500;

/**
 * Must match SIGN_IN_TOOL_DESCRIPTION on the server. Says the whole rule a built-in Bot reads in its
 * computer guidance, because a connected Bot whose framework drops system messages sees only this.
 */
const DESCRIPTION =
  "Ask the person you work for to sign you in to a website. Call this on a sign-in page where the person has not asked for something else, also when you were given the username or email: do not fill in the sign-in fields yourself, and do not ask for the password with computer_request_secret unless they asked for it. They get a private sign-in form outside this conversation, where they can pick a saved login, type one in once, or take over the browser, and their login is typed straight into your browser by the computer. You never see the username, password or code, and must never ask for them any other way. What the person asks for comes first: when they say they will sign in or type their password themselves, or ask you to hand them the browser, call computer_request_help instead; when they ask for the masked box, call computer_request_secret; either once you have done what they asked of you, such as filling in their username. Writing 'please sign in' in your answer asks nobody: call this instead. Open the site's sign-in page first, then call this with the site's address. This turn pauses until they answer; you are then told only whether it worked.";

type Outcome = {
  ok?: boolean;
  signedIn?: boolean;
  site?: string;
  requestId?: string;
  result?: string;
  reason?: string;
  /**
   * The app the Bot holds, connected, that does what the sign-in was for. Set when the server asked
   * nobody to sign in and pointed the Bot at the app instead.
   */
  connectedApp?: string;
};

function parse(result: string | undefined): Outcome {
  if (!result) return {};
  try {
    const value = JSON.parse(result) as unknown;
    return value && typeof value === "object" ? (value as Outcome) : {};
  } catch {
    return {};
  }
}

/**
 * The open chat's half of `computer_request_sign_in`.
 *
 * The handler opens the request and waits on it; the render draws a card whose button opens the
 * private form in a dialog. The form posts to the server, never into this tool call, so neither the
 * arguments nor the result the model reads ever carry a credential. An unattended turn uses the
 * headless tool of the same name, and its owner gets the form as a link on their delivery channels.
 *
 * THE CARD FINDS ITS REQUEST ON THE SERVER, by the tool call that asked, never from state the
 * handler sets here. The SDK keeps the renderer from this component's first render and does not
 * re-register it when it changes (see approval-tools.tsx), so the request id the handler used to put
 * in state never reached the card, and it waited with no way to open the form.
 */
/** A sign-in is typed into the Bot's browser, so it is offered with the browser; see `bot-offer.ts`. */
const OFFERED: Readonly<Record<string, OfferRule>> = {
  computer_request_sign_in: offeredBrowser,
};

export function SignInTool() {
  const botOf = useBotOfCall();
  // Stable for the provider's life, so the SDK's once-registered handler may keep it.
  const queryClient = useQueryClient();
  useOfferedTo(OFFERED);
  useFrontendTool({
    name: "computer_request_sign_in",
    description: DESCRIPTION,
    parameters: z.object({
      site: z
        .string()
        .describe("The website's address, e.g. https://example.com"),
      reason: z
        .string()
        .optional()
        .describe("Why you need to be signed in, in a few words"),
    }),
    handler: async (
      input: { site: string; reason?: string },
      { signal, toolCall, agent }: ToolCallContext = {},
    ) => {
      const asked = await requestSignIn(
        {
          // Into the browser of the Bot that asked, which need not be the one on screen.
          botId: botOf(agent),
          site: input.site,
          ...(input.reason ? { reason: input.reason } : {}),
          ...(toolCall?.id ? { toolCallId: toolCall.id } : {}),
        },
        signal,
      );
      if (!asked.ok) return { ok: false, reason: asked.reason };
      const id = asked.request.id;
      // Draw the button now: a background tab does not poll, and the card may have looked before
      // the request existed.
      void queryClient.invalidateQueries({ queryKey: passwordKeys.pending() });
      const deadline = Date.now() + WAIT_MS;
      let failures = 0;
      while (Date.now() < deadline) {
        if (signal?.aborted)
          return {
            ok: false,
            requestId: id,
            result: "The request was stopped.",
          };
        let failed: unknown;
        const state = await readSignIn(id, signal, (error) => {
          failed = error;
        });
        failures = state ? 0 : failures + 1;
        if (state && FINAL_SIGN_IN.includes(state.status))
          return {
            ok: state.status === "signed_in",
            signedIn: state.status === "signed_in",
            site: state.origin,
            requestId: id,
            result:
              state.outcome ??
              (state.status === "signed_in"
                ? `Signed in to ${state.origin}.`
                : `The sign-in to ${state.origin} did not complete.`),
            note: "You were not told the credentials and must never ask for them another way.",
          };
        // A failed read waits on the app's one rule (doubled, never sooner than Retry-After), so
        // a 429 is not asked again on the usual beat while it lasts (lib/failure-wait.ts).
        const wait = state
          ? POLL_MS
          : (waitAfterFailure(failed, failures, POLL_MS) ?? POLL_MS);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      return {
        ok: false,
        requestId: id,
        result: "Nobody signed in. Do not ask for the login another way.",
      };
    },
    render: ({ args, result, status, toolCallId }) => {
      const outcome = parse(result);
      return (
        <SignInCard
          site={typeof args?.site === "string" ? args.site : ""}
          toolCallId={toolCallId}
          // A sign-in the server holds is waiting until its answer comes (`heldByServer`).
          running={status !== "complete" || isWaitingForPerson(outcome)}
          held={status === "complete" && isWaitingForPerson(outcome)}
          outcome={isWaitingForPerson(outcome) ? {} : outcome}
        />
      );
    },
  });
  return null;
}

function SignInCard({
  site,
  toolCallId,
  running,
  held = false,
  outcome,
}: {
  site: string;
  toolCallId?: string;
  running: boolean;
  /** The server holds this call: it opened the request before the call stopped on it. */
  held?: boolean;
  outcome: Outcome;
}) {
  const [open, setOpen] = useState(false);
  // While the call waits there is no result to carry the id, so the open request that this call
  // asked for is looked up instead, polled until the handler has opened it.
  const lookup = running && !outcome.requestId && Boolean(toolCallId);
  const { data: requests, isFetchedAfterMount } = useQuery({
    ...pendingSignInRequestsQueryOptions(),
    enabled: lookup,
    refetchInterval: (query) =>
      query.state.data?.some((request) => request.toolCallId === toolCallId)
        ? false
        : POLL_MS,
  });
  const requestId =
    outcome.requestId ??
    (lookup
      ? requests?.find((request) => request.toolCallId === toolCallId)?.id
      : undefined);
  /*
   * NEVER "WAITING FOR YOU" WITH NOTHING TO PRESS. A call the server holds had its request opened
   * before it stopped, so a fresh list without it means the request has ended: answered, closed at
   * its time, or left behind once the conversation went on. Its answer reaches the Bot from the
   * server, and this card says it ended rather than waiting on a request that is gone.
   */
  const ended = held && lookup && isFetchedAfterMount && !requestId;
  const waiting = running && !ended;
  // Back to the private sign-in from the Bot's browser: this card's form opens again, at the step it left.
  const asked = waiting ? requestId : undefined;
  useEffect(() => {
    if (!asked) return;
    return onPrivateSignInAsked((id) => {
      if (id !== asked) return false;
      setOpen(true);
      return true;
    });
  }, [asked]);
  /*
   * NOBODY WAS ASKED: the Bot holds this site's app, connected, and was pointed at it instead. Not a
   * failed sign-in, and the server's sentence is for the Bot, so the person reads only what happened.
   */
  if (!running && outcome.connectedApp)
    return (
      <ToolLine label="No sign-in needed" detail={site}>
        <p className="text-muted-foreground text-sm">
          {outcome.connectedApp} is connected, so your Bot uses it instead.
        </p>
      </ToolLine>
    );
  return (
    <div className="flex flex-col gap-2">
      <ToolLine
        label={
          ended
            ? "Sign-in ended"
            : running
              ? "Waiting for you to sign in"
              : outcome.signedIn
                ? "Signed in"
                : "Sign-in did not complete"
        }
        detail={site}
        running={waiting}
        failed={!running && !outcome.signedIn}
      >
        {!running && (outcome.result ?? outcome.reason) ? (
          <p className="text-muted-foreground text-sm">
            {outcome.result ?? outcome.reason}
          </p>
        ) : undefined}
      </ToolLine>
      {/* Outside the line, so the one thing the person must do is not behind a disclosure. */}
      {waiting && requestId ? (
        <div>
          <Button size="sm" onClick={() => setOpen(true)}>
            <IconLock />
            Open private sign-in
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Sign in to {site}</DialogTitle>
                <DialogDescription>
                  Goes to your Bot's browser, not into this conversation.
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="mt-4 overflow-y-auto">
                <SignInForm
                  inDialog
                  requestId={requestId}
                  onOpenBrowser={() => setOpen(false)}
                />
              </DialogBody>
            </DialogContent>
          </Dialog>
        </div>
      ) : null}
    </div>
  );
}
