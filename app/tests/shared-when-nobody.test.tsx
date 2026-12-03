import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

const CHANNEL = "shared-when-nobody";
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
let me = PRIYA;
let setting: string | undefined = "nobody";
const patches: unknown[] = [];
let reads = 0;
const group: GroupFixture = {
  bots: [{ id: "ada", name: "Ada" }],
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
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === conversationPath(CHANNEL)) {
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as {
          whenNobodyNamed?: string;
        };
        patches.push(body);
        setting = body.whenNobodyNamed;
        return Response.json({
          conversation: { id: CHANNEL, whenNobodyNamed: setting },
        });
      }
      reads += 1;
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Launch",
          botIds: ["ada"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
          ...(setting === undefined ? {} : { whenNobodyNamed: setting }),
        },
      });
    }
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
        user: { id: me.userId, role: "user", email: me.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [{ id: "ada", name: "Ada", avatarSeed: "ada" }],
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
  me = PRIYA;
  setting = "nobody";
  patches.length = 0;
  reads = 0;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

async function openDialog() {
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
  await view.findByText("When nobody is named");
  return view;
}

test("the person who started it can change who answers", async () => {
  const view = await openDialog();
  const user = userEvent.setup({ document });
  const select = await view.findByRole("combobox", {
    name: "When nobody is named",
  });
  await waitFor(() => expect(select.textContent).toContain("Nobody answers"));
  await user.click(select);
  await user.click(
    await view.findByRole("option", { name: "OpenBot picks who answers" }),
  );
  await waitFor(() =>
    expect(patches).toEqual([{ whenNobodyNamed: "openbot-picks" }]),
  );
  // The conversation is read again, so every screen showing it says the new choice.
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  await waitFor(() =>
    expect(select.textContent).toContain("OpenBot picks who answers"),
  );
});

test("anyone else sees it but cannot change it", async () => {
  me = MARCUS;
  setting = "openbot-picks";
  const view = await openDialog();
  expect(await view.findByText("OpenBot picks who answers")).not.toBeNull();
  expect(
    view.queryByRole("combobox", { name: "When nobody is named" }),
  ).toBeNull();
});

test("an unknown setting reads as nobody answers", async () => {
  me = MARCUS;
  setting = "a-later-choice";
  const view = await openDialog();
  expect(await view.findByText("Nobody answers")).not.toBeNull();
});

test("the empty conversation says what happens to a message that names nobody", async () => {
  setting = "openbot-picks";
  let view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} shared />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to everyone here. OpenBot picks a Bot to answer when you name none.",
    ),
  ).not.toBeNull();
  cleanup();
  queryClient.clear();
  setting = "nobody";
  view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} shared />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText(
      "Say something to everyone here. Name a Bot with @ to ask it.",
    ),
  ).not.toBeNull();
});
