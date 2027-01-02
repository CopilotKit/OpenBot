import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { channelQueryOptions } from "@/lib/channels/queries";
import { REQUESTS_AT_ONCE } from "@/lib/client";
import { hostAccessQueryOptions } from "@/lib/computers/host-access";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  attachmentLimitsQueryOptions,
  botAdminQueryOptions,
  deploymentCapabilitiesQueryOptions,
  personalOrderQueryOptions,
  sharedConversationAttachmentsQueryOptions,
  sharedConversationsQueryOptions,
  subthreadListQueryOptions,
} from "@/lib/deployment/queries";
import { planQueryOptions } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { conversationPath, problemBody } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A MINUTE OF AN OPEN PAGE, COUNTED: how many requests it sends, and how many it has in flight at
 * once, against what OpenBot Cloud takes from one person (12 at once on each server).
 *
 * FOUND ON STAGING (builds 332 and 333, 1 Jan 2027): one person was refused ("You're sending more
 * requests than OpenBot can take at once. Try again in a second.") on their tasks, their requests,
 * their conversations, a Bot's computer and Routines, with two tabs open and then with one. Measured
 * there, one tab opening a conversation had 16 to 18 requests in flight at once: the conversation
 * read 14 to 16 times (once for each part that showed it), the deployment read 10 times (once for
 * each thing made of it), a dozen conversations a request was raised in read each by its id, and the
 * Bot's computer page read folder access every two seconds and, once a read of the wheel failed
 * (a 429 included), the wheel every second for as long as it stayed open.
 *
 * Drawn for real, through the app's one query client and its generated client, to a stand-in at the
 * API's address that answers as the server does, a little later, and counts what it was asked: the
 * parts of a conversation and of a Bot's computer as they mount one after another while a screen
 * opens, then a minute of it left open. The computer's wheel is refused as the server refuses it,
 * with a 429 and `Retry-After`.
 */

const originalFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;

const CONVERSATION = "channel_open";
const COMPUTER = "computer_open";
const CONTROL_PATH = `/api/v2/organizations/default/computers/${COMPUTER}/control`;
const HOST_ACCESS_PATH = "/api/v2/organizations/default/people/me/host-access";
const PLAN_PATH = "/api/v2/organizations/default/plan";
/** How long the stand-in takes to answer: a request is in flight for that long. */
const ANSWER_MS = 50;
/** What the server says to wait after refusing the wheel, in seconds. */
const RETRY_AFTER_S = 2;

let asked = new Map<string, number>();
let inFlight = 0;
let mostInFlight = 0;

function count(path: string) {
  asked.set(path, (asked.get(path) ?? 0) + 1);
}

function askedFor(path: string): number {
  return asked.get(path) ?? 0;
}

function answer(path: string): Response {
  if (path === DEPLOYMENT_PATH)
    return NativeResponse.json(deploymentBody({ botComputers: true }));
  if (path === conversationPath(CONVERSATION))
    return NativeResponse.json({
      conversation: {
        id: CONVERSATION,
        name: "Open conversation",
        botIds: ["bot_open"],
        work: [],
      },
    });
  if (path === HOST_ACCESS_PATH)
    return NativeResponse.json({
      connected: true,
      desktop: true,
      grants: [],
      pending: [],
    });
  if (path === CONTROL_PATH)
    return new NativeResponse(
      JSON.stringify(
        problemBody(
          429,
          "You're sending more requests than OpenBot can take at once. Try again in a second.",
          "RATE_LIMITED",
        ),
      ),
      {
        status: 429,
        headers: {
          "content-type": "application/problem+json",
          "Retry-After": String(RETRY_AFTER_S),
        },
      },
    );
  return new NativeResponse(null, { status: 404 });
}

/** A server that answers every request `ANSWER_MS` later, counting each and what it holds at once. */
function serve() {
  asked = new Map();
  inFlight = 0;
  mostInFlight = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    count(path);
    inFlight += 1;
    mostInFlight = Math.max(mostInFlight, inFlight);
    return new Promise<Response>((resolve) =>
      setTimeout(() => {
        inFlight -= 1;
        resolve(answer(path));
      }, ANSWER_MS),
    );
  }) as typeof fetch;
}

beforeAll(() => {
  GlobalRegistrator.register();
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Let `ms` of the clock go by, answering every request as it comes due. */
async function pass(ms: number) {
  const step = 50;
  for (let elapsed = 0; elapsed < ms; elapsed += step)
    await act(async () => {
      jest.advanceTimersByTime(Math.min(step, ms - elapsed));
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    });
}

/**
 * A part of the conversation's screen that shows the conversation (its header, its dock, its menu)
 * and the organization's plan, a read that sets no time of its own to stand.
 */
function ConversationPart() {
  useQuery(channelQueryOptions(CONVERSATION));
  useQuery(planQueryOptions());
  return null;
}

/** The things a screen makes of the deployment as it opens, each under a key of its own. */
function DeploymentParts() {
  useQuery(sharedConversationsQueryOptions());
  useQuery(botAdminQueryOptions());
  useQuery(sharedConversationAttachmentsQueryOptions());
  useQuery(personalOrderQueryOptions());
  useQuery(subthreadListQueryOptions());
  useQuery(attachmentLimitsQueryOptions());
  useQuery(deploymentCapabilitiesQueryOptions());
  return null;
}

/** The Bot's computer page: who has the wheel, and the folders it may open. */
function ComputerPart() {
  useComputerControl(COMPUTER);
  useQuery(hostAccessQueryOptions());
  return null;
}

/** The parts of the page, mounting one more at a time as a screen does while it opens. */
const PARTS = Array.from({ length: 12 }, (_, index) => `part-${index}`);
let showMore: () => void = () => {};
function OpeningPage() {
  const [shown, setShown] = useState(1);
  showMore = () => setShown((now) => Math.min(now + 1, PARTS.length));
  return (
    <>
      <DeploymentParts />
      <ComputerPart />
      {PARTS.slice(0, shown).map((part) => (
        <ConversationPart key={part} />
      ))}
    </>
  );
}

test("a page opening and left open for a minute asks each thing once, backs off a refusal, and stays within a third of what one server takes", async () => {
  jest.useFakeTimers();
  // Each wait is drawn at random; drawn at the top, so the counts here are the most there can be.
  const draw = jest.spyOn(Math, "random").mockReturnValue(0);
  try {
    serve();
    render(
      <QueryClientProvider client={queryClient}>
        <OpeningPage />
      </QueryClientProvider>,
    );
    // The screen's parts appear over its first three seconds, one every quarter of a second.
    for (let part = 1; part < PARTS.length; part++) {
      await pass(250);
      await act(async () => showMore());
    }
    await pass(60_000);

    // The conversation, the plan and the deployment: read once each, however many parts show them.
    expect(askedFor(conversationPath(CONVERSATION))).toBe(1);
    expect(askedFor(PLAN_PATH)).toBe(1);
    expect(askedFor(DEPLOYMENT_PATH)).toBe(1);
    // Folder access, with nothing waiting on it: a few times a minute, not every two seconds.
    expect(askedFor(HOST_ACCESS_PATH)).toBeLessThanOrEqual(6);
    // The wheel, refused each time: asked later each time, never sooner than it was told.
    expect(askedFor(CONTROL_PATH)).toBeLessThanOrEqual(10);
    expect(askedFor(CONTROL_PATH)).toBeGreaterThanOrEqual(2);

    // The whole page, over its first minute.
    const total = [...asked.values()].reduce((sum, one) => sum + one, 0);
    expect(total).toBeLessThanOrEqual(20);
    /*
     * Never more at once than the page's own cap, a third of the 12 OpenBot Cloud takes from one
     * person on a server, so two tabs together stay well inside it.
     */
    expect(mostInFlight).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
    expect(REQUESTS_AT_ONCE * 2).toBeLessThan(12);

    // Code that asks for a read to know what the server says now is still asked of the server.
    const asking = queryClient.fetchQuery(planQueryOptions());
    await pass(200);
    await asking;
    expect(askedFor(PLAN_PATH)).toBe(2);
  } finally {
    draw.mockRestore();
  }
}, 60_000);
