import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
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
import { atTestEnd } from "../../tests/support/wait-until";

/**
 * Who answers a message that names no Bot is OpenBot's pick, not a setting (2026-12-03): one Bot in
 * a group conversation; in a shared one, one Bot, or none while the people talk to each other. The
 * empty conversation says so, and the people dialog has no choice to make.
 */

const CHANNEL = "empty-who-answers";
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
let shared = true;
const group: GroupFixture = {
  bots: [
    { id: "ada", name: "Ada" },
    { id: "grace", name: "Grace" },
  ],
  people: [PRIYA, MARCUS],
  messages: [],
};
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Launch",
          botIds: ["ada", "grace"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared,
        },
      });
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: PRIYA.userId, role: "user", email: PRIYA.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        { id: "ada", name: "Ada", avatarSeed: "ada" },
        { id: "grace", name: "Grace", avatarSeed: "grace" },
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
    return Response.json({ people: [], nextCursor: null });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  shared = true;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("an empty shared conversation says a Bot answers only when it is named with @", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} shared />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to everyone here. To ask a Bot, start with @ and its name.",
    ),
  ).not.toBeNull();
});

test("alone in a shared conversation with one Bot, the Bot answers without being named, as the server does", async () => {
  const { bots, people } = group;
  group.bots = [{ id: "ada", name: "Ada" }];
  group.people = [PRIYA];
  atTestEnd(() => {
    group.bots = bots;
    group.people = people;
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} shared />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to Ada. Once someone else is here, start with @ and its name to ask it.",
    ),
  ).not.toBeNull();
});

test("an empty plain group keeps today's words: every Bot answers in turn", async () => {
  shared = false;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to Ada and Grace. Every Bot answers in turn; start with @Name to ask just one.",
    ),
  ).not.toBeNull();
});

test("the people dialog has no choice of who answers", async () => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <GroupPeopleButton channelId={CHANNEL} shared />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: /2 people/ }));
  await view.findByText("Marcus");
  expect(view.queryByText("When nobody is named")).toBeNull();
});
