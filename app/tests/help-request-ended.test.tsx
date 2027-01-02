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
import { HelpRequestCard } from "@/components/computer/help-request-card";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/**
 * A TAKE-OVER THAT ENDED WITHOUT A HAND-BACK SAYS HOW IT ENDED, WITH NOTHING LEFT TO PRESS.
 *
 * Found on staging: a job's Bot asked the person to take over its browser, and the request ended
 * without a hand-back, the person pressing Cancel request, or another conversation's request taking
 * the computer. The card stayed "needs you" with its buttons greyed and no word of what happened;
 * opened again, a cancelled request read "Nobody took over".
 *
 * Drawn for real: the card as the conversation draws the Bot's call, from the answer the server now
 * writes for it, and, before that answer reaches the conversation, from the computer's own control
 * state read through the generated client, against a server stand-in at the API's address.
 */

const CONTROL =
  /^\/api\/v2\/organizations\/default\/computers\/([^/]+)\/control$/;
const CALL = "call-help";
const ASKED = "Please confirm the page looks right";
const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const SINCE = new Date(0).toISOString();
function asking(toolCallId: string, status: "waiting" | "cancelled") {
  return {
    holder: "bot",
    since: SINCE,
    requested: status === "waiting",
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
    request: {
      id: `request-${toolCallId}`,
      toolCallId,
      reason: ASKED,
      source: "model",
      status,
      createdAt: SINCE,
      updatedAt: SINCE,
    },
  } satisfies ComputerControlState;
}

/** A computer whose control read answers `state()` each time it is asked. */
function computer(state: () => ComputerControlState) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (CONTROL.test(path)) return Response.json(state());
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

function card(botId: string, result?: string) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HelpRequestCard
        botId={botId}
        reason={ASKED}
        result={result}
        toolCallId={CALL}
      />
    </QueryClientProvider>,
  );
}

/** The ended card: its state, and whether anything on it can still be pressed. */
function ended(view: ReturnType<typeof render>) {
  const group = view.getByRole("group");
  return {
    state: group.getAttribute("data-ended"),
    buttons: view.queryAllByRole("button").length,
    asking: view.queryAllByRole("region").length,
  };
}

test("a cancelled request's card says it was cancelled, with nothing to press", () => {
  computer(() => asking(CALL, "cancelled"));
  const view = card(
    "bot-cancelled",
    JSON.stringify({
      ok: false,
      requestId: `request-${CALL}`,
      handoffStatus: "cancelled",
      reason: "The person cancelled the request.",
    }),
  );
  expect(ended(view)).toEqual({ state: "cancelled", buttons: 0, asking: 0 });
});

test("a request another conversation's request replaced says so, not that nobody took over", () => {
  computer(() => asking("call-other", "waiting"));
  const view = card(
    "bot-replaced",
    JSON.stringify({
      ok: false,
      requestId: `request-${CALL}`,
      handoffStatus: "interrupted",
      replaced: true,
      reason: "Another conversation asked for the computer.",
    }),
  );
  expect(ended(view)).toEqual({ state: "replaced", buttons: 0, asking: 0 });
});

test("before the answer arrives, a card whose request the computer ended says it ended, with nothing to press", async () => {
  let state = asking(CALL, "waiting");
  computer(() => state);
  const view = card("bot-live-cancel");
  // Open: the card asks, with its buttons.
  await waitFor(() =>
    expect(view.getAllByRole("button").length).toBeGreaterThan(0),
  );
  state = asking(CALL, "cancelled");
  await waitFor(
    () =>
      expect(ended(view)).toEqual({
        state: "cancelled",
        buttons: 0,
        asking: 0,
      }),
    { timeout: 10_000 },
  );
});

test("before the answer arrives, a card that saw its request open and then another call's request says it was replaced", async () => {
  let state = asking(CALL, "waiting");
  computer(() => state);
  const view = card("bot-live-replace");
  await waitFor(() =>
    expect(view.getAllByRole("button").length).toBeGreaterThan(0),
  );
  // Another conversation's Bot asks for the same computer: the computer's open request is that one now.
  state = asking("call-other", "waiting");
  await waitFor(
    () =>
      expect(ended(view)).toEqual({
        state: "replaced",
        buttons: 0,
        asking: 0,
      }),
    { timeout: 10_000 },
  );
});
