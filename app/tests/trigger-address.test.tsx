import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { Triggers } from "@/components/responsibilities/triggers";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import { queryClient } from "@/query-client";
import { goalTriggersPath, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The address a goal's webhook trigger shows, to paste into the sending service, is the one the
 * server answers in `url`: on the address it gives programs, never the one the app is open at.
 *
 * Found on OpenBot Cloud (4 and 5 Dec 2026): the app is open at an address whose edge checks for
 * bots, and the trigger addresses it showed were on that address. A Cloudflare Worker and curl
 * posting to them were answered with a challenge page no script can pass, so the triggers never
 * fired. The same server is reached for programs at an address with no bot check.
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "https://app.openbot.example.com/" }),
);
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const GOAL: ResponsibilityRecord = {
  id: "goal-1",
  botId: "lead-desk",
  conversationId: "conversation-1",
  threadId: "thread-1",
  title: "Watch the queue",
  instruction: "Tell me when the queue backs up.",
  successCriteria: "",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
};

const PATH = "/api/events/triggers/t1";

function serving(url: string | undefined) {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (pathOf(input) !== goalTriggersPath(GOAL.id))
      return Response.json({ error: "not served" }, { status: 404 });
    return Response.json({
      nextCursor: null,
      triggers: [
        {
          id: "t1",
          goalId: GOAL.id,
          kind: "webhook",
          config: { kind: "webhook", filter: { eventTypes: [] } },
          hasSecret: true,
          enabled: true,
          path: PATH,
          // A server from before `url` leaves it out.
          ...(url === undefined ? {} : { url }),
          address: null,
          createdAt: "2026-11-10T10:00:00Z",
          updatedAt: "2026-11-10T10:00:00Z",
        },
      ],
    });
  }) as unknown as typeof fetch;
}

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <Triggers goal={GOAL} />
    </QueryClientProvider>,
  );
}

test("a webhook trigger shows the address the server gives programs, not the app's", async () => {
  serving(`https://api.openbot.example.com${PATH}`);
  const view = draw();
  expect(
    await view.findByText(`https://api.openbot.example.com${PATH}`),
  ).toBeTruthy();
  expect(view.queryByText(`https://app.openbot.example.com${PATH}`)).toBeNull();
});

test("a server from before `url` is reached at the address the app is open at", async () => {
  serving(undefined);
  const view = draw();
  expect(
    await view.findByText(`https://app.openbot.example.com${PATH}`),
  ).toBeTruthy();
});
