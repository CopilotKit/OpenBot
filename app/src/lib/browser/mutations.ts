import type {
  BrowserApiState,
  BrowserNarrationRequest,
  BrowserNavigateRequest,
  BrowserOpenResponse,
  BrowserTabsRequest,
  RealBrowser,
  RealBrowserOpenResponse,
} from "@openbot/shared/openbot-browser";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  changePersonBrowserTabs,
  clearPersonBrowser,
  narrateInPersonBrowser,
  navigatePersonBrowser,
  openPersonBrowser,
  recordInPersonBrowser,
} from "@/lib/api/generated/browsers/browsers";
import {
  type ApiRequestOptions,
  idempotencyKey,
  organizationId,
} from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { computerKeys } from "@/lib/computers/queries";
import { inBackground } from "@/lib/in-background";
import { browserKeys } from "./queries";

function invalidateBrowser(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: browserKeys.all });
}

/**
 * The browser as the server just answered it: drawn at once, and read again behind the screen. The
 * read is polled, so one already on its way, asked before the write, is dropped first: it would draw
 * the browser as it was. A write that answers this is done when the server answers, not a second
 * round trip later.
 */
async function answered(queryClient: QueryClient, state: BrowserApiState) {
  await queryClient.cancelQueries({ queryKey: browserKeys.state });
  queryClient.setQueryData(browserKeys.state, state);
  inBackground(invalidateBrowser(queryClient));
}

/**
 * Opens the person's browser, or brings it forward when it is already open: a window on their desktop where a
 * host-side computer runs people's browsers, and elsewhere (hosted OpenBot, OpenBot Desktop) a browser the page shows. The answer says which, and names the computer the live screen
 * streams.
 *
 * With a host-side computer it may instead be the person's own everyday Chrome or Edge (`opened`): brought forward when the
 * Recorder in it is connected, or showing the Recorder's store page for them to add it.
 */
export function openBrowserMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: openBrowser,
    /*
     * Waited for, and only this one read: the answer names the window and the computer, not the
     * browser's state (open, its tabs), which the screen is drawn from and only the server knows.
     */
    onSuccess: () => invalidateBrowser(queryClient),
  });
}

/** A key for this write alone, as every write to the person's browser carries. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

function openBrowser(): Promise<BrowserOpenResponse | RealBrowserOpenResponse> {
  return openPersonBrowser(organizationId(), "me", once(), {
    fallback: "Couldn't open your browser. Try again.",
  });
}

export type BrowserRecordingStart = {
  title: string;
  language?: string;
  /** Whether the person narrates this recording, as they chose: the Recorder opens a microphone only when true. */
  narrate?: boolean;
};

function startBrowserRecording(
  variables: BrowserRecordingStart,
): Promise<BrowserApiState> {
  return recordInPersonBrowser(
    organizationId(),
    "me",
    {
      action: "start",
      title: variables.title,
      ...(variables.language ? { language: variables.language } : {}),
      ...(variables.narrate !== undefined
        ? { narrate: variables.narrate }
        : {}),
    },
    once(),
    { fallback: "Couldn't start recording. Try again." },
  );
}

/** Starts recording the tab the person is on, named for the task. `language` is the one narration is heard in. */
export function startBrowserRecordingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: startBrowserRecording,
    onSuccess: (state) => answered(queryClient, state),
  });
}

const REAL_BROWSER_NAMES: Record<RealBrowser, string> = {
  chrome: "Google Chrome",
  msedge: "Microsoft Edge",
};

/**
 * What the person is told when Open put the Recorder's page in the store of their own browser, rather than opening a
 * browser with the Recorder in it: the page is there, in the browser named, and adding it is what lets them record in
 * that browser.
 */
export function storeOpenedSentence(browser: RealBrowser): string {
  return `The OpenBot Recorder's page is open in ${REAL_BROWSER_NAMES[browser]}. Add it there to record in your own browser.`;
}

/** What the person is told when Start recording found their own everyday browser rather than the one OpenBot opens:
 * OpenBot cannot start the Recorder there, so they start it with its own button. */
export const RECORD_THERE =
  "Your browser is open. Start recording with the Recorder's button in its toolbar.";

/**
 * Start recording where the browser is a window on the person's desktop: opens it, or brings it forward,
 * and starts recording in it, so the person is doing the task as soon as the window is in front of them. Open answers
 * once the Recorder in it is connected, so the start that follows finds it ready.
 *
 * Where Open brought forward the person's own everyday Chrome or Edge instead (`opened`), OpenBot cannot start the
 * Recorder in it: the person is told to press its button there.
 */
export function openAndStartBrowserRecordingMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      variables: BrowserRecordingStart,
    ): Promise<BrowserApiState> => {
      const opened = await openBrowser();
      if ("opened" in opened)
        throw new Error(
          opened.opened === "store"
            ? storeOpenedSentence(opened.browser)
            : RECORD_THERE,
        );
      return startBrowserRecording(variables);
    },
    // Read again on a refusal too: Open may have opened the browser before the start was refused.
    onSuccess: (state) => answered(queryClient, state),
    onError: () => inBackground(invalidateBrowser(queryClient)),
  });
}

export function stopBrowserRecordingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<BrowserApiState> =>
      recordInPersonBrowser(
        organizationId(),
        "me",
        { action: "stop" },
        once(),
        {
          fallback: "Couldn't stop recording. Try again.",
        },
      ),
    onSuccess: (state) => answered(queryClient, state),
  });
}

/** A new tab, or switching to or closing one, in the browser the page shows. */
export function browserTabsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (request: BrowserTabsRequest): Promise<BrowserApiState> =>
      changePersonBrowserTabs(organizationId(), "me", request, once(), {
        fallback: "Couldn't change the tabs. Try again.",
      }),
    onSuccess: (state) => answered(queryClient, state),
  });
}

/** An address typed into the address bar, or back, forward or reload, in the tab the person is on. */
export function navigateBrowserMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (request: BrowserNavigateRequest): Promise<BrowserApiState> =>
      navigatePersonBrowser(organizationId(), "me", request, once(), {
        fallback: "Couldn't open that page. Try again.",
      }),
    onSuccess: (state) => answered(queryClient, state),
  });
}

/**
 * Wipes the person's browser: cookies, saved passwords, history and site storage, which signs it out of everything. One
 * that was open opens again, fresh; the answer is the browser after it.
 */
export function clearBrowserMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<BrowserApiState> =>
      clearPersonBrowser(organizationId(), "me", once(), {
        fallback: "Couldn't clear your browser. Try again.",
      }),
    // Settings > Computer lists the browser too, with whether it runs: read again behind the screen.
    onSuccess: (state) => answered(queryClient, state),
    onSettled: (_state, error) =>
      inBackground(
        ...(error ? [invalidateBrowser(queryClient)] : []),
        queryClient.invalidateQueries({ queryKey: computerKeys.fleet() }),
      ),
  });
}

type Unsent<T> = T extends unknown ? Omit<T, "sentAt"> : never;
/** A narration post as the page makes it: `sentAt` is stamped as it leaves (`sendNarration`). */
export type NarrationPost = Unsent<BrowserNarrationRequest>;

/**
 * One thing the person's narration says to the Recorder in their browser: a phrase they said, with when they started
 * and stopped saying it, or that they began a phrase or stopped speaking.
 *
 * `sentAt` is this computer's clock as the post leaves, stamped here rather than by the caller: the server shifts every
 * time in it by its own clock on arrival minus `sentAt`, so a post that waited its turn must not carry the time it
 * was queued.
 *
 * A plain function rather than a mutation: nothing cached changes, and it is a step inside a recording rather than a
 * write somebody pressed a button for. It answers whether the post was taken, and when it was not, the server's own
 * sentence if it said one, instead of throwing, because that is told to the person beside the narration switch and the
 * recording carries on.
 */
export function sendNarration(post: NarrationPost): Promise<NarrationAnswer> {
  return sendNarrationWith(
    (narration, options) =>
      narrateInPersonBrowser(
        organizationId(),
        "me",
        narration,
        once(),
        options,
      ),
    post,
  );
}

/** Whether a narration post was taken, and when it was not, the server's own sentence for why if it said one. */
export type NarrationAnswer =
  | { ok: true }
  | { ok: false; error: string | null };

/**
 * `sendNarration` through `send`, the narration operation of the person's own browser or of a Bot's browser
 * (`lib/bot-browser`), which take the same body and answer the same way.
 *
 * The fallback is empty on purpose: a refusal then carries the server's own sentence or nothing, and only the
 * server's is told to the person.
 */
export async function sendNarrationWith(
  send: (
    narration: BrowserNarrationRequest,
    options: ApiRequestOptions,
  ) => Promise<unknown>,
  post: NarrationPost,
): Promise<NarrationAnswer> {
  try {
    await send({ ...post, sentAt: Date.now() } as BrowserNarrationRequest, {
      fallback: "",
    });
    return { ok: true };
  } catch (error) {
    const said = error instanceof ClientError ? error.message.trim() : "";
    return { ok: false, error: said || null };
  }
}
