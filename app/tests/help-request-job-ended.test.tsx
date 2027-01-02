import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { HelpRequestCard } from "@/components/computer/help-request-card";
import { JobEndedHere } from "@/components/computer/job-ended-ask";
import type { JobEnd } from "@/lib/tasks/queries";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/**
 * ONCE A JOB HAS ENDED, NOTHING IN ITS CONVERSATION ASKS THE PERSON AT THE BOT'S BROWSER.
 *
 * Found on staging: a job's Bot asked the person to take over its browser; the person took the job's
 * subthread over, handed it back, and the job finished. The subthread still said the Bot needed them,
 * with Control computer and Cancel request, and "A browser task is paused in this conversation" with
 * Resume task, because the Bot's call never got its answer and the computer still said it waited.
 *
 * Drawn for real: the card as the conversation draws the Bot's call, with the stand-in answer the
 * server holds for it, and the conversation's banner, against a computer that still says the request
 * waits (a tab that has not heard the server withdraw it yet), read through the generated client
 * from a stand-in at the API's address. The job's end is what the conversation's screen reads from the
 * job (`JobEndedHere`), live and on a fresh load.
 */

const CONTROL =
  /^\/api\/v2\/organizations\/default\/computers\/([^/]+)\/control$/;
const CALL = "call-help";
const ASKED = "Please pick the seats yourself";
/** The answer the server holds for a call still waiting on the person (`heldByServer`). */
const HELD = JSON.stringify({ waiting: true });
const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const SINCE = new Date(0).toISOString();
/** The computer still says the Bot's request waits on the person. */
const WAITING = {
  holder: "bot",
  since: SINCE,
  requested: true,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
  request: {
    id: `request-${CALL}`,
    toolCallId: CALL,
    reason: ASKED,
    source: "model",
    status: "waiting",
    createdAt: SINCE,
    updatedAt: SINCE,
  },
} satisfies ComputerControlState;

function computerStillWaits() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (CONTROL.test(path)) return Response.json(WAITING);
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

function wrap(end: JobEnd | null, children: ReactNode) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <JobEndedHere.Provider value={end}>{children}</JobEndedHere.Provider>
    </QueryClientProvider>
  );
}

function card(botId: string) {
  return (
    <HelpRequestCard
      botId={botId}
      reason={ASKED}
      result={HELD}
      toolCallId={CALL}
    />
  );
}

/** What the card offers: its ended state, and the two buttons a request waiting on the person has. */
function offers(view: ReturnType<typeof render>) {
  return {
    ended: view.queryByRole("group")?.getAttribute("data-ended") ?? null,
    control: view.queryAllByRole("button", { name: /control computer/i })
      .length,
    cancel: view.queryAllByRole("button", { name: /cancel request/i }).length,
    asking: view.queryAllByRole("region").length,
  };
}

for (const [end, ending] of [
  ["done", "run_ended"],
  ["failed", "run_ended"],
  ["stopped", "stopped"],
  ["stopped_short", "stopped"],
] as const)
  test(`a job that ended (${end}) leaves its take-over request closed, with nothing to press, on a fresh load`, async () => {
    computerStillWaits();
    const view = render(wrap(end, card(`bot-${end}`)));
    await settleReactWork();
    expect(offers(view)).toEqual({
      ended: ending,
      control: 0,
      cancel: 0,
      asking: 0,
    });
  });

test("live: the card asks while the job is under way, and closes the moment the job ends", async () => {
  computerStillWaits();
  const view = render(wrap(null, card("bot-live")));
  // Under way: the card asks, with Cancel request on it.
  await waitFor(() => expect(offers(view).cancel).toBe(1));
  expect(offers(view).asking).toBe(1);
  view.rerender(wrap("done", card("bot-live")));
  await waitFor(() =>
    expect(offers(view)).toEqual({
      ended: "run_ended",
      control: 0,
      cancel: 0,
      asking: 0,
    }),
  );
});

/** The conversation's transcript: the Bot's call for help, answered only with the server's stand-in. */
function askedAgent() {
  return {
    messages: [
      {
        id: "asked",
        role: "assistant" as const,
        content: "",
        toolCalls: [
          {
            id: CALL,
            type: "function" as const,
            function: {
              name: "computer_request_help",
              arguments: JSON.stringify({ reason: ASKED }),
            },
          },
        ],
      },
      { id: "held", role: "tool" as const, toolCallId: CALL, content: HELD },
    ],
    isRunning: false,
    setMessages: () => {},
  };
}

function banner(jobEnded: boolean) {
  return (
    <HandoffResumeNotice
      agent={askedAgent()}
      botId="bot-banner"
      jobEnded={jobEnded}
      ready
      run={async () => undefined}
    />
  );
}

test("the paused-task banner offers Resume while the job waits, and is gone once the job ends, live and on a fresh load", async () => {
  computerStillWaits();
  const view = render(wrap(null, banner(false)));
  await waitFor(() =>
    expect(view.getByRole("button", { name: /resume task/i })).toBeTruthy(),
  );
  view.rerender(wrap("done", banner(true)));
  await waitFor(() => expect(view.queryByRole("status")).toBeNull());
  expect(view.queryByRole("button", { name: /resume task/i })).toBeNull();
  // A fresh load of the ended job's conversation: no banner at all.
  cleanup();
  const fresh = render(wrap("done", banner(true)));
  await settleReactWork();
  expect(fresh.queryByRole("status")).toBeNull();
});
