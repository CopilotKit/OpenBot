import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { conversationPath, membersOf, messagesOf } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Explicit "Show earlier messages" control at the top of paged group conversations (#2507),
 * letting a reader fetch the next older page on demand while keeping a persistent `role="status"`
 * live region mounted for loading and error announcements.
 */

const CHANNEL = "channel_earlier_test";
const ASSISTANT = "general-assistant";
const KNOWLEDGE = "knowledge";
const PRIYA = {
  userId: "user-priya",
  email: "priya@example.test",
  name: "Priya Shah",
  creator: true,
};

const NEWER_PAGE = [
  {
    id: "m-new-1",
    ownerUserId: PRIYA.userId,
    agentId: null,
    text: "Latest question",
    status: "completed",
    createdAt: "2026-12-10T10:00:00.000Z",
  },
  {
    id: `m-new-1:${ASSISTANT}`,
    ownerUserId: PRIYA.userId,
    agentId: ASSISTANT,
    text: "Latest reply",
    status: "completed",
    createdAt: "2026-12-10T10:01:00.000Z",
  },
];

const OLDER_PAGE = [
  {
    id: "m-old-1",
    ownerUserId: PRIYA.userId,
    agentId: null,
    text: "Earlier question from page two",
    status: "completed",
    createdAt: "2026-12-09T10:00:00.000Z",
  },
];

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;
let requestedCursors: (string | null)[] = [];
let failNextOlderRead = false;

function withTallViewport<T>(run: () => Promise<T>): Promise<T> {
  const scrollHeightDesc = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollHeight",
  );
  const scrollTopDesc = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTop",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return 3000;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get() {
      return 2000;
    },
    set() {},
  });

  return run().finally(() => {
    if (scrollHeightDesc)
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollHeight",
        scrollHeightDesc,
      );
    else
      delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
    if (scrollTopDesc)
      Object.defineProperty(HTMLElement.prototype, "scrollTop", scrollTopDesc);
    else delete (HTMLElement.prototype as { scrollTop?: unknown }).scrollTop;
  });
}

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
    const botsAnswer = answerBotsList(url, init, {
      visible: [
        { id: ASSISTANT, name: "General Assistant", avatarSeed: ASSISTANT },
        { id: KNOWLEDGE, name: "Knowledge", avatarSeed: KNOWLEDGE },
      ],
    });
    if (botsAnswer) return botsAnswer;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if (url.pathname === conversationPath(CHANNEL, "/members")) {
      return NativeResponse.json({
        members: membersOf({
          bots: [
            { id: ASSISTANT, name: "General Assistant" },
            { id: KNOWLEDGE, name: "Knowledge" },
          ],
          people: [PRIYA],
        }),
        nextCursor: null,
      });
    }
    if (url.pathname === conversationPath(CHANNEL, "/messages")) {
      const cursor = url.searchParams.get("cursor");
      requestedCursors.push(cursor);
      if (cursor === "page-2") {
        if (failNextOlderRead) {
          failNextOlderRead = false;
          return new NativeResponse(null, { status: 500 });
        }
        return NativeResponse.json({
          messages: messagesOf({ messages: OLDER_PAGE }),
          nextCursor: null,
        });
      }
      return NativeResponse.json({
        messages: messagesOf({ messages: NEWER_PAGE }),
        nextCursor: "page-2",
      });
    }
    return new NativeResponse(null, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  requestedCursors = [];
  failNextOlderRead = false;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("group chat renders a 'Show earlier messages' button when older pages exist and loads them on click", async () => {
  await withTallViewport(async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );

    await view.findByText("Latest reply");
    const button = await view.findByRole("button", {
      name: "Show earlier messages",
    });
    const row = view.container.querySelector("[data-older-messages]");
    expect(row?.getAttribute("data-older-messages")).toBe("more");
    // Persistent live region is mounted alongside (not wrapping) the button.
    const status = row?.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.contains(button)).toBe(false);
    expect(requestedCursors).toEqual([null]);

    fireEvent.click(button);

    expect(
      await view.findByText("Earlier question from page two"),
    ).toBeTruthy();
    expect(requestedCursors).toEqual([null, "page-2"]);
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: "Show earlier messages" }),
      ).toBeNull(),
    );
  });
});

test("group chat announces load failure in the persistent status region and recovers via Try again", async () => {
  failNextOlderRead = true;
  await withTallViewport(async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );

    await view.findByText("Latest reply");
    const showButton = await view.findByRole("button", {
      name: "Show earlier messages",
    });
    const row = view.container.querySelector("[data-older-messages]");
    const initialStatus = row?.querySelector('[role="status"]');
    expect(initialStatus).not.toBeNull();

    fireEvent.click(showButton);

    const retryButton = await view.findByRole("button", { name: "Try again" });
    expect(row?.getAttribute("data-older-messages")).toBe("failed");
    expect(row?.querySelector('[role="status"]')).toBe(initialStatus);
    expect(initialStatus?.textContent).toBe("Couldn’t load earlier messages.");

    fireEvent.click(retryButton);

    expect(
      await view.findByText("Earlier question from page two"),
    ).toBeTruthy();
    expect(requestedCursors).toEqual([null, "page-2", "page-2"]);
  });
});

test("rapid same-tick double-clicks on 'Show earlier messages' fire only one page request", async () => {
  await withTallViewport(async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <GroupChat channelId={CHANNEL} />
      </QueryClientProvider>,
    );

    await view.findByText("Latest reply");
    const button = await view.findByRole("button", {
      name: "Show earlier messages",
    });

    fireEvent.click(button);
    fireEvent.click(button);

    expect(
      await view.findByText("Earlier question from page two"),
    ).toBeTruthy();
    expect(requestedCursors).toEqual([null, "page-2"]);
  });
});
