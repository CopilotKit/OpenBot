import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { SHARE_ANSWER_FOR_GOOD } from "@openbot/shared/private-answer-words";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EACH PERSON'S OWN APPS IN A SHARED CONVERSATION (Bot Admin, David 16 Dec 2026): an answer from
 * Marcus's own Gmail is his until he shares it, as Copilot in Teams and Claude in Slack show such an
 * answer to its asker first. Marcus reads it with Share with the chat and Keep to me; Priya reads
 * only that Ada is working with Marcus's own apps, or that he kept it; the card to connect his own
 * account is his alone. The transcript is the server's shape, `private` and all (the server sends
 * nobody else the words).
 */

const CHANNEL = "own-apps";
const ADA = "ada";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const MARCUS = {
  userId: "marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};

type Line = GroupFixture["messages"][number];
const asked: Line = {
  id: "m1",
  ownerUserId: MARCUS.userId,
  agentId: null,
  text: "@Ada check my inbox",
  status: "completed",
  createdAt: new Date().toISOString(),
};
const privateLine = (over: Partial<Line>): Line => ({
  id: "m1:ada:own",
  ownerUserId: MARCUS.userId,
  agentId: ADA,
  text: "",
  status: "completed",
  createdAt: new Date().toISOString(),
  ...over,
});
let group: GroupFixture;
let reader = MARCUS;
const shared: { body: unknown; path: string }[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/share")) {
      const body = JSON.parse(String(init?.body)) as { decision: string };
      shared.push({ body, path: url.pathname });
      const line = group.messages.find((one) => one.id === "m1:ada:own");
      return Response.json({
        id: "m1:ada:own",
        role: "bot",
        personId: MARCUS.userId,
        botId: ADA,
        text: line?.text ?? "",
        status: "completed",
        createdAt: line?.createdAt,
        private: {
          personId: MARCUS.userId,
          state: body.decision === "share" ? "shared" : "kept",
          apps: ["Gmail"],
        },
      });
    }
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: reader.userId, role: "user", email: reader.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [{ id: ADA, name: "Ada", avatarSeed: ADA }],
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
  shared.length = 0;
  reader = MARCUS;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

async function open() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <GroupChat channelId={CHANNEL} shared />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.queryByText("@Ada check my inbox")).not.toBeNull(),
  );
  return view;
}

test("the asker reads the answer from their own apps first, and shares it with the chat", async () => {
  group = {
    bots: [{ id: ADA, name: "Ada" }],
    people: [PRIYA, MARCUS],
    messages: [
      asked,
      privateLine({
        text: "Your flight is confirmed.",
        private: { personId: MARCUS.userId, state: "held", apps: ["Gmail"] },
      }),
    ],
  };
  const view = await open();
  await view.findByText("Your flight is confirmed.");
  expect(view.getByText(/only you can see this/)).not.toBeNull();
  // Before choosing, he is told sharing can't be taken back: the button's own description says it.
  const share = view.getByRole("button", { name: "Share with the chat" });
  const described = share.getAttribute("aria-describedby");
  expect(
    described ? document.getElementById(described)?.textContent : null,
  ).toBe(SHARE_ANSWER_FOR_GOOD);
  fireEvent.click(share);
  await waitFor(() =>
    expect(shared).toEqual([
      {
        body: { decision: "share" },
        path: conversationPath(CHANNEL, "/messages/m1%3Aada%3Aown/share"),
      },
    ]),
  );
  // Shared, it reads as any reply, saying it came from his own Gmail.
  expect(await view.findByText("You shared this, from your own Gmail."));
  expect(view.queryByRole("button", { name: "Keep to me" })).toBeNull();
});

test("Keep to me keeps it, and says so", async () => {
  group = {
    bots: [{ id: ADA, name: "Ada" }],
    people: [PRIYA, MARCUS],
    messages: [
      asked,
      privateLine({
        text: "Your flight is confirmed.",
        private: { personId: MARCUS.userId, state: "held", apps: ["Gmail"] },
      }),
    ],
  };
  const view = await open();
  fireEvent.click(await view.findByRole("button", { name: "Keep to me" }));
  expect(await view.findByText("You kept this to yourself.")).not.toBeNull();
  expect(shared.map((one) => one.body)).toEqual([{ decision: "keep" }]);
});

test("everyone else reads only that the Bot is working with the asker's own apps, with nothing to press", async () => {
  reader = PRIYA;
  group = {
    bots: [{ id: ADA, name: "Ada" }],
    people: [PRIYA, MARCUS],
    messages: [
      asked,
      privateLine({
        status: "running",
        private: { personId: MARCUS.userId, state: "held", apps: ["Gmail"] },
      }),
    ],
  };
  const view = await open();
  expect(
    await view.findByText(
      "Checking Marcus's own Gmail for them. Only Marcus sees the answer.",
    ),
  ).not.toBeNull();
  expect(
    view.queryByRole("button", { name: "Share with the chat" }),
  ).toBeNull();
});

test("a kept answer tells everyone else it was kept", async () => {
  reader = PRIYA;
  group = {
    bots: [{ id: ADA, name: "Ada" }],
    people: [PRIYA, MARCUS],
    messages: [
      asked,
      privateLine({
        private: { personId: MARCUS.userId, state: "kept", apps: ["Gmail"] },
      }),
    ],
  };
  const view = await open();
  expect(
    await view.findByText("Marcus kept this answer to themselves."),
  ).not.toBeNull();
});

test("an asker who hasn't connected the app gets their own card to connect it, and nothing to share", async () => {
  group = {
    bots: [{ id: ADA, name: "Ada" }],
    people: [PRIYA, MARCUS],
    messages: [
      asked,
      privateLine({
        text: "Connect your Gmail and I'll check it for you.",
        private: {
          personId: MARCUS.userId,
          state: "held",
          apps: ["Gmail"],
          connectApp: { appId: "gmail", title: "Gmail" },
        },
      }),
    ],
  };
  const view = await open();
  await view.findByText("Connect your Gmail and I'll check it for you.");
  expect(
    view.getByText(/Connect your own Gmail account, then ask again/),
  ).not.toBeNull();
  expect(
    view.queryByRole("button", { name: "Share with the chat" }),
  ).toBeNull();
});
