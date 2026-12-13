import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { RecentDeliveries } from "@/components/settings/devices";
import {
  notificationsResponse,
  type TodayReachability,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Settings → Notifications, Recent deliveries: every message OpenBot sent the person outside the web
 * app, named in the words the rest of the page uses. A row once read "push · attention" and
 * "failed": the server's own names for the channel, the kind and the state.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** One `delivery_outbox` row, as the API lists what was sent. */
const delivery = (
  id: string,
  transport: string,
  kind: string,
  state: string,
  error: string | null = null,
) => ({
  id,
  ownerUserId: "person",
  channelId: "channel",
  agentId: "bot",
  threadId: "thread",
  bindingId: null,
  deviceId: null,
  transport,
  text: "What was sent",
  kind,
  requestId: null,
  state,
  providerId: null,
  error,
  createdAt: "2026-10-30T22:24:30Z",
  updatedAt: "2026-10-30T22:24:30Z",
});

function draw(deliveries: ReturnType<typeof delivery>[]) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    notificationsResponse(init?.method ?? "GET", String(input), {
      deliveries: deliveries as TodayReachability["deliveries"],
    }) ?? new Response(null, { status: 404 })) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RecentDeliveries />
    </QueryClientProvider>,
  );
}

const rowOf = (title: HTMLElement) =>
  title.closest('[data-slot="item-content"]')?.textContent ?? "";

test("each row names its kind and its channel in the words the routing switches use", async () => {
  const view = draw([
    delivery(
      "ping",
      "push",
      "attention",
      "failed",
      "Expo delivery failed (DeviceNotRegistered).",
    ),
    delivery("reply", "slack", "reply", "delivered"),
    delivery("approval", "teams", "approval", "sent"),
    delivery("question", "sms", "question", "queued"),
  ]);
  const ping = rowOf(await view.findByText("Something needs you"));
  expect(ping).toContain("Push");
  expect(ping).toContain("Failed");
  expect(ping).toContain("Expo delivery failed (DeviceNotRegistered).");
  expect(rowOf(view.getByText("Progress"))).toContain("Slack");
  expect(rowOf(view.getByText("Progress"))).toContain("Delivered");
  expect(rowOf(view.getByText("Decision"))).toContain("Microsoft Teams");
  expect(rowOf(view.getByText("Decision"))).toContain("Sent");
  expect(rowOf(view.getByText("Question"))).toContain("SMS");
  expect(rowOf(view.getByText("Question"))).toContain("Waiting to send");
  const page = view.container.textContent ?? "";
  for (const raw of ["attention", "push ·", "slack ·", "teams", "sms ·"])
    expect(page).not.toContain(raw);
});

/*
 * FOUND HERE: the list was one read of the newest hundred, with no way past them, so a delivery
 * older than a hundred others could never be read back. Now it is the API's pages: the newest 50,
 * and each older page on Show more, until the last.
 */
test("every delivery can be read back, a page at a time, however many were sent", async () => {
  const sent = Array.from({ length: 120 }, (_, index) => ({
    ...delivery(`d${index}`, "push", "reply", "delivered"),
    // Each a distinct failure, so every row can be found by its own words.
    error: `Delivery number ${index} bounced.`,
  }));
  const asked: string[] = [];
  // The server's paging: `limit` rows from the cursor, and a cursor while more follow.
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    if (!url.pathname.endsWith("/people/me/deliveries"))
      return new Response(null, { status: 404 });
    asked.push(url.search);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const page = sent.slice(start, start + limit);
    return Response.json({
      deliveries: page.map((one) => ({
        ...one,
        conversationId: "c1",
        botId: "b1",
      })),
      nextCursor: start + limit < sent.length ? String(start + limit) : null,
    });
  }) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RecentDeliveries />
    </QueryClientProvider>,
  );

  // The newest page first, not the whole outbox.
  expect(await view.findByText("Delivery number 49 bounced.")).toBeTruthy();
  expect(view.queryByText("Delivery number 50 bounced.")).toBeNull();
  (await view.findByRole("button", { name: "Show more" })).click();
  expect(await view.findByText("Delivery number 99 bounced.")).toBeTruthy();
  (await view.findByRole("button", { name: "Show more" })).click();
  // The oldest, past the hundred the list once stopped at.
  expect(await view.findByText("Delivery number 119 bounced.")).toBeTruthy();
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  expect(view.getAllByText(/^Delivery number \d+ bounced\.$/)).toHaveLength(
    120,
  );
  expect(asked).toEqual([
    "?limit=50",
    "?limit=50&cursor=50",
    "?limit=50&cursor=100",
  ]);
});

test("a state with no plain word of its own is never shown as the server's name for it", async () => {
  const view = draw([
    delivery(
      "unsure",
      "slack",
      "attention",
      "unknown",
      "OpenTag delivery failed (invalid_auth).",
    ),
    delivery(
      "stopped",
      "sms",
      "attention",
      "opted_out",
      "Twilio reports this number opted out (21610). Nothing was sent.",
    ),
    delivery("handed", "push", "reply", "accepted"),
    delivery("going", "slack", "question", "running"),
  ]);
  expect(await view.findAllByText("Something needs you")).toHaveLength(2);
  const page = view.container.textContent ?? "";
  for (const raw of ["unknown", "opted_out", "accepted", "running"])
    expect(page).not.toContain(raw);
  expect(page).toContain("Not confirmed");
  expect(page).toContain("Not sent");
  expect(page).toContain("Sending");
});
