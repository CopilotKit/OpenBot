import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  dayLabel,
  GroupChat,
  opensNewDay,
} from "@/components/channels/group-chat";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { answerGroupRead, type GroupFixture } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * When each line of a group conversation was said.
 *
 * The server keeps the time for every line (`GET /conversations/{id}/messages` answers `createdAt`
 * for each), and the transcript drew none of it: a reader coming back to a long conversation could
 * not tell whether a reply came seconds or days after the question, nor line a reply up against
 * the audit trail. Each line now carries the time it was said, and a divider says which day the
 * lines under it were said on.
 *
 * A line with no time carries none: the server answers null where the time was not kept, and a
 * missing time is drawn as nothing rather than as a wrong one.
 */

const CHANNEL = "channel_97ea1195-9e93-48e7-8508-855f909dd76f";
const ASSISTANT = "general-assistant";
const READER = {
  userId: "Lr9Xh2mVq0cT5sNwJ8bYpE1kUa6dFzGi",
  email: "marcus@example.test",
  name: "Marcus Bell",
  creator: false,
};
const OTHER = {
  userId: "n4Qk2c8YlZpS0mWfVb1eTj7RuH3xAoGd",
  email: "priya@example.test",
  name: "Priya Shah",
  creator: true,
};

/** A time on a day, counted from today, in the reader's own zone. */
function onDay(daysFromToday: number, hour: number) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  date.setHours(hour, 30, 0, 0);
  return date.toISOString();
}

/** The clock time of a moment, as the transcript draws it. */
function clockTime(at: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at));
}

let group: GroupFixture;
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
        user: { id: READER.userId, role: "user", email: READER.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: ASSISTANT, name: "General Assistant", avatarSeed: ASSISTANT },
      ],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, group);
    if (read) return read;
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

/** The transcript as it is drawn, once its lines are there. */
async function transcript() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("[data-slot='message-time']").length,
    ).toBeGreaterThan(0),
  );
  return view.container;
}

test("each line carries the time it was said, with the whole date on hover", async () => {
  const said = onDay(0, 9);
  group = {
    bots: [{ id: ASSISTANT, name: "General Assistant" }],
    people: [OTHER, READER],
    messages: [
      {
        id: "m-1",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "Can you write the budget down?",
        status: "completed",
        createdAt: said,
      },
      {
        id: "m-1:assistant",
        ownerUserId: OTHER.userId,
        agentId: ASSISTANT,
        text: "Done.",
        status: "completed",
        createdAt: said,
      },
    ],
  };
  const container = await transcript();
  const times = [
    ...container.querySelectorAll<HTMLElement>("[data-slot='message-time']"),
  ];
  expect(times).toHaveLength(2);
  for (const time of times) {
    expect(time.getAttribute("datetime")).toBe(said);
    expect(time.textContent).toBe(clockTime(said));
    expect(time.getAttribute("title")).toBe(new Date(said).toLocaleString());
  }
});

test("a line the server gave no time for carries none", async () => {
  group = {
    bots: [{ id: ASSISTANT, name: "General Assistant" }],
    people: [OTHER, READER],
    messages: [
      {
        id: "m-1",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "Can you write the budget down?",
        status: "completed",
        createdAt: "",
      },
      {
        id: "m-2",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "And the totals too?",
        status: "completed",
        createdAt: onDay(0, 9),
      },
    ],
  };
  const container = await transcript();
  const times = [
    ...container.querySelectorAll<HTMLElement>("[data-slot='message-time']"),
  ];
  expect(times).toHaveLength(1);
  expect(times[0].getAttribute("datetime")).toBe(onDay(0, 9));
});

test("the day a line was said on is said when the day changes", async () => {
  const yesterday = onDay(-1, 22);
  const today = onDay(0, 9);
  group = {
    bots: [{ id: ASSISTANT, name: "General Assistant" }],
    people: [OTHER, READER],
    messages: [
      {
        id: "m-1",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "Can you write the budget down?",
        status: "completed",
        createdAt: yesterday,
      },
      {
        id: "m-2",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "And the totals too?",
        status: "completed",
        createdAt: today,
      },
    ],
  };
  const container = await transcript();
  const dividers = [
    ...container.querySelectorAll<HTMLElement>(
      "[data-slot='group-day-divider']",
    ),
  ];
  expect(dividers.map((divider) => divider.textContent)).toEqual([
    "Yesterday",
    "Today",
  ]);
});

test("a conversation read in one day needs no divider", async () => {
  group = {
    bots: [{ id: ASSISTANT, name: "General Assistant" }],
    people: [OTHER, READER],
    messages: [
      {
        id: "m-1",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "Can you write the budget down?",
        status: "completed",
        createdAt: onDay(0, 9),
      },
      {
        id: "m-2",
        ownerUserId: OTHER.userId,
        agentId: null,
        text: "And the totals too?",
        status: "completed",
        createdAt: onDay(0, 10),
      },
    ],
  };
  const container = await transcript();
  expect(
    container.querySelectorAll("[data-slot='group-day-divider']"),
  ).toHaveLength(0);
});

test("the day a line was said on is named in the reader's own words", () => {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const lastYear = new Date(now);
  lastYear.setFullYear(lastYear.getFullYear() - 1);
  expect(dayLabel(now.toISOString(), now.getTime())).toBe("Today");
  expect(dayLabel(yesterday.toISOString(), now.getTime())).toBe("Yesterday");
  // A day in another year carries the year, so it cannot be read as this year's.
  expect(dayLabel(lastYear.toISOString(), now.getTime())).toContain(
    String(lastYear.getFullYear()),
  );
});

test("a line opens a new day only when the day before it was another day", () => {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const later = new Date(now);
  later.setHours(23, 0, 0, 0);
  const today = now.toISOString();
  const before = yesterday.toISOString();
  const after = later.toISOString();
  expect(opensNewDay(before, today, now.getTime())).toBe(true);
  expect(opensNewDay(today, after, now.getTime())).toBe(false);
  // The first line of a conversation opens a day only when it is not today's.
  expect(opensNewDay(undefined, today, now.getTime())).toBe(false);
  expect(opensNewDay(undefined, before, now.getTime())).toBe(true);
});
