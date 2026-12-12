import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import {
  formatDayDivider,
  formatFullMessageTime,
  formatMessageTime,
  shouldShowDayDivider,
} from "@/components/channels/message-time";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  membersOf,
  messagesOf,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Message timestamps and day dividers in group conversations (#2500, #2507):
 * - pure formatting rules across today, yesterday, older same-year dates, previous years,
 *   year boundaries, DST transitions, and null/invalid inputs;
 * - rendered `<time>` elements and day dividers in GroupChat, while keeping every direct child
 *   of MessageScrollerContent a MessageScrollerItem so prepend anchoring stays intact.
 */

const CHANNEL = "channel_message_time_test";
const ASSISTANT = "general-assistant";
const KNOWLEDGE = "knowledge";
const PRIYA = {
  userId: "user-priya",
  email: "priya@example.test",
  name: "Priya Shah",
  creator: true,
};

const normalizeSpaces = (value: string | null): string | null =>
  value?.replace(/\s+/g, " ") ?? null;

// Pure rule tests (fixed `now`, independent of wall clock)
test("formatMessageTime formats today, same-year older dates, previous year, and invalid values", () => {
  const now = new Date(2026, 11, 12, 15, 30); // Local Dec 12, 2026 3:30 PM
  const today = new Date(2026, 11, 12, 9, 5).toISOString();
  const sameYear = new Date(2026, 11, 8, 14, 15).toISOString();
  const prevYear = new Date(2025, 11, 31, 23, 45).toISOString();

  expect(normalizeSpaces(formatMessageTime(today, now, "en-US"))).toBe(
    "9:05 AM",
  );
  const sameYearFormatted = normalizeSpaces(
    formatMessageTime(sameYear, now, "en-US"),
  );
  expect(sameYearFormatted).toContain("Dec 8");
  expect(sameYearFormatted).toContain("2:15 PM");
  expect(normalizeSpaces(formatMessageTime(prevYear, now, "en-US"))).toContain(
    "2025",
  );
  expect(formatMessageTime(null, now, "en-US")).toBeNull();
  expect(formatMessageTime("", now, "en-US")).toBeNull();
  expect(formatMessageTime("not-a-date", now, "en-US")).toBeNull();
});

test("formatDayDivider handles today, yesterday, year boundary, and DST boundary", () => {
  const now = new Date(2026, 0, 1, 10, 0); // Jan 1, 2026
  const today = new Date(2026, 0, 1, 8, 0).toISOString();
  const yesterdayAcrossYear = new Date(2025, 11, 31, 22, 0).toISOString();
  const olderPrevYear = new Date(2025, 11, 20, 12, 0).toISOString();

  expect(formatDayDivider(today, now, "en-US")).toBe("Today");
  expect(formatDayDivider(yesterdayAcrossYear, now, "en-US")).toBe("Yesterday");
  expect(normalizeSpaces(formatDayDivider(olderPrevYear, now, "en-US"))).toBe(
    "Dec 20, 2025",
  );

  // Across a spring-forward / fall-back day boundary, calendar-day math still resolves Yesterday.
  const afterSpringDst = new Date(2026, 2, 9, 12, 0); // Mar 9, 2026
  const springDstDay = new Date(2026, 2, 8, 1, 30).toISOString();
  expect(formatDayDivider(springDstDay, afterSpringDst, "en-US")).toBe(
    "Yesterday",
  );

  expect(formatDayDivider(null, now, "en-US")).toBeNull();
  expect(formatDayDivider("bad", now, "en-US")).toBeNull();
});

test("shouldShowDayDivider triggers only on valid date transitions", () => {
  const dayOneMorning = new Date(2026, 11, 10, 9, 0).toISOString();
  const dayOneEvening = new Date(2026, 11, 10, 21, 0).toISOString();
  const dayTwoMorning = new Date(2026, 11, 11, 8, 0).toISOString();

  expect(shouldShowDayDivider(undefined, dayOneMorning)).toBe(true);
  expect(shouldShowDayDivider(dayOneMorning, dayOneEvening)).toBe(false);
  expect(shouldShowDayDivider(dayOneEvening, dayTwoMorning)).toBe(true);
  expect(shouldShowDayDivider(dayOneMorning, "")).toBe(false);
  expect(shouldShowDayDivider("", dayTwoMorning)).toBe(true);
});

test("formatFullMessageTime returns a full date/time string and null for invalid values", () => {
  const iso = new Date(2026, 11, 12, 14, 5).toISOString();
  const full = normalizeSpaces(formatFullMessageTime(iso, "en-US"));
  expect(full).toContain("2026");
  expect(full).toContain("2:05 PM");
  expect(formatFullMessageTime(null, "en-US")).toBeNull();
});

// Component tests with GroupChat
const fixture: GroupFixture = {
  bots: [
    { id: ASSISTANT, name: "General Assistant" },
    { id: KNOWLEDGE, name: "Knowledge" },
  ],
  people: [PRIYA],
  messages: [
    {
      id: "m-day1-1",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "First day question",
      status: "completed",
      createdAt: new Date(2026, 11, 10, 9, 15).toISOString(),
    },
    {
      id: `m-day1-undated:${KNOWLEDGE}`,
      ownerUserId: PRIYA.userId,
      agentId: KNOWLEDGE,
      text: "Undated mid-day reply",
      status: "completed",
      createdAt: "",
    },
    {
      id: `m-day1-1:${ASSISTANT}`,
      ownerUserId: PRIYA.userId,
      agentId: ASSISTANT,
      text: "First day reply",
      status: "completed",
      createdAt: new Date(2026, 11, 10, 9, 16).toISOString(),
    },
    {
      id: "m-day2-1",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "Second day follow-up",
      status: "completed",
      createdAt: new Date(2026, 11, 11, 11, 0).toISOString(),
    },
    {
      id: `m-day2-1:${ASSISTANT}`,
      ownerUserId: PRIYA.userId,
      agentId: ASSISTANT,
      text: "Undated reply",
      status: "completed",
      createdAt: "",
    },
  ],
};

const SHARED_CHANNEL = "channel_message_time_shared_test";
const sharedFixture: GroupFixture = {
  bots: [
    { id: ASSISTANT, name: "General Assistant" },
    { id: KNOWLEDGE, name: "Knowledge" },
  ],
  people: [
    PRIYA,
    {
      userId: "user-dev",
      email: "dev@example.test",
      name: "Dev Patel",
      creator: false,
    },
  ],
  messages: [
    {
      id: "s-day1-1",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "Shared morning question",
      status: "completed",
      createdAt: new Date(2026, 11, 10, 9, 0).toISOString(),
    },
    {
      id: "s-day1-join",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "Dev Patel joined",
      status: "completed",
      createdAt: "",
      event: { action: "joined", actorId: PRIYA.userId, personId: "user-dev" },
    },
    {
      id: `s-day1-bot:${ASSISTANT}`,
      ownerUserId: PRIYA.userId,
      agentId: ASSISTANT,
      askedBy: PRIYA.userId,
      text: "Shared bot reply",
      status: "completed",
      createdAt: new Date(2026, 11, 10, 9, 5).toISOString(),
    },
    {
      id: `s-day1-private:${KNOWLEDGE}`,
      ownerUserId: PRIYA.userId,
      agentId: KNOWLEDGE,
      askedBy: PRIYA.userId,
      text: "Private draft reply",
      status: "completed",
      createdAt: new Date(2026, 11, 10, 9, 6).toISOString(),
      private: { state: "pending", apps: ["Gmail"] },
    },
    {
      id: `s-day1-running:${ASSISTANT}`,
      ownerUserId: PRIYA.userId,
      agentId: ASSISTANT,
      askedBy: PRIYA.userId,
      text: "",
      status: "running",
      createdAt: new Date(2026, 11, 10, 9, 7).toISOString(),
    },
  ],
};

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: PRIYA.userId, role: "user", email: PRIYA.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: ASSISTANT, name: "General Assistant", avatarSeed: ASSISTANT },
        { id: KNOWLEDGE, name: "Knowledge", avatarSeed: KNOWLEDGE },
      ],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, fixture);
    if (read) return read;
    if (url.pathname === conversationPath(SHARED_CHANNEL, "/members")) {
      return Response.json({
        members: membersOf(sharedFixture),
        nextCursor: null,
      });
    }
    if (url.pathname === conversationPath(SHARED_CHANNEL, "/messages")) {
      const wireMessages = messagesOf(sharedFixture).map((msg) => {
        const source = sharedFixture.messages.find((m) => m.id === msg.id);
        return source?.event
          ? { ...msg, role: "system", event: source.event }
          : msg;
      });
      return Response.json({ messages: wireMessages, nextCursor: null });
    }
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("GroupChat draws a send time under each dated message and day dividers only when the day changes", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );

  await view.findByText("Undated reply");

  const times = view.container.querySelectorAll(
    'time[data-slot="message-time"]',
  );
  // 3 dated messages, 1 undated message (renders no <time>)
  expect(times).toHaveLength(3);
  for (const el of times) {
    const title = el.getAttribute("title");
    expect(el.getAttribute("dateTime")).toBeTruthy();
    expect(title).toBeTruthy();
    expect(el.querySelector(".sr-only")?.textContent).toBe(title ?? undefined);
  }

  // 2 distinct days (Dec 10 and Dec 11), so 2 day dividers
  const dividers = view.container.querySelectorAll('[data-slot="day-divider"]');
  expect(dividers).toHaveLength(2);

  // Every direct non-spacer child of MessageScrollerContent stays a MessageScrollerItem
  const content = view.container.querySelector(
    '[data-slot="message-scroller-content"]',
  );
  expect(content).not.toBeNull();
  const children = Array.from(content?.children ?? []).filter(
    (child) => !child.hasAttribute("data-message-scroller-spacer"),
  );
  expect(children).toHaveLength(5);
  for (const child of children) {
    expect(child.getAttribute("data-slot")).toBe("message-scroller-item");
  }
});

test("shared GroupChat avoids duplicate day dividers across undated membership rows and shows times on finished shared/private Bot lines", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={SHARED_CHANNEL} shared />
    </QueryClientProvider>,
  );

  await view.findByText("Private draft reply");
  expect(
    view.container.querySelector('[data-slot="membership-line"]'),
  ).not.toBeNull();
  expect(view.container.querySelector("[data-private-answer]")).not.toBeNull();

  // One calendar day (Dec 10) despite an undated MembershipLine between dated rows.
  const dividers = view.container.querySelectorAll('[data-slot="day-divider"]');
  expect(dividers).toHaveLength(1);

  // Person line + completed SharedBotLine + completed PrivateBotLine = 3 times
  // (undated MembershipLine and empty running SharedBotLine render no <time>).
  const times = view.container.querySelectorAll(
    'time[data-slot="message-time"]',
  );
  expect(times).toHaveLength(3);
});
