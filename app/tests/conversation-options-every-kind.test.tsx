import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ConversationOptions,
  type OptionsBot,
  optionsBotOf,
} from "@/components/main-chat/conversation-options";
import { askForOptions } from "@/components/main-chat/conversation-options-request";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";
import { channelKeys } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY KIND OF CONVERSATION HAS ITS OPTIONS, in its head in the new design.
 *
 * The list of subthreads lists every conversation of the person's beside their main chats: a
 * subthread, a Bot's handed-out work, an older conversation from before main chats, one imported from
 * ChatGPT, Claude or Grok, and one whose Bot they no longer have. Each opens with an options menu
 * that offers what the options for a conversation have always offered (Pin, and for anything but a
 * main chat Move to… and Delete), and the list's "All subthread options" opens it.
 *
 * FOUND IN 1.5: the options were drawn only for a Bot's main chat and a subthread started from one,
 * with the Bot in the person's list. An older or imported conversation lost Pin, Move to… and Delete
 * on its own screen, and "All subthread options" on its row opened nothing.
 *
 * A new kind of conversation goes in KINDS; a kind the head draws no options for fails here.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const LEDGER = { id: "ledger", name: "Ledger" };

function conversation(overrides: Partial<AgentChannel>): AgentChannel {
  return {
    id: "conversation-1",
    name: "Ledger",
    agentIds: [LEDGER.id],
    threadId: "thread-1",
    active: true,
    lastMessageAt: "2026-11-02T09:00:00.000Z",
    ...overrides,
  } as AgentChannel;
}

function listed(
  channel: AgentChannel,
  more: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    ...channel,
    summary: "Quarterly close checklist",
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    owner: true,
    ...more,
  } as ChannelSummary;
}

/**
 * An imported conversation as the import writes it: one Bot, the person its only member, named as
 * its Bot (the channel's `name`), its own title as the summary, no main chat, no origin, and where it
 * came from.
 */
function imported(id: string, source: string, sourceName: string) {
  return conversation({
    id,
    threadId: `thread-${id}`,
    importedFrom: {
      source,
      sourceName,
      importedAt: "2026-12-20T10:00:00.000Z",
    },
  });
}

type Kind = {
  name: string;
  channel: AgentChannel;
  /** Where the list has it: a Bot's list read already, or the roster read when the menu opens. */
  from: "bot-list" | "roster";
  /** The Bot as the person's list has it; undefined where they no longer have it. */
  bot: OptionsBot | undefined;
  menu: "Chat options" | "Subthread options";
};

const KINDS: Kind[] = [
  {
    name: "a Bot's main chat",
    channel: conversation({ id: "main-ledger", main: true }),
    from: "bot-list",
    bot: LEDGER,
    menu: "Chat options",
  },
  {
    name: "a subthread started from the main chat",
    channel: conversation({ id: "sub-1", originConversationId: "main-ledger" }),
    from: "bot-list",
    bot: LEDGER,
    menu: "Subthread options",
  },
  {
    name: "an older conversation, from before main chats",
    channel: conversation({ id: "older-1" }),
    from: "bot-list",
    bot: LEDGER,
    menu: "Subthread options",
  },
  ...(
    [
      ["chatgpt", "ChatGPT"],
      ["claude", "Claude"],
      ["grok", "Grok"],
    ] as const
  ).map(
    ([source, sourceName]): Kind => ({
      name: `a chat imported from ${sourceName}, opened from a link`,
      channel: imported(`imported-${source}`, source, sourceName),
      from: "roster",
      bot: LEDGER,
      menu: "Subthread options",
    }),
  ),
  {
    name: "a subthread whose Bot the person no longer has",
    channel: conversation({
      id: "sub-gone",
      originConversationId: "main-ledger",
    }),
    from: "bot-list",
    bot: undefined,
    menu: "Subthread options",
  },
];

/** What each change to a conversation asked for, in order. */
const changes: unknown[] = [];

function serve(roster: ChannelSummary[]) {
  changes.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input).split("?")[0] ?? "";
    if (method === "PATCH" && path.startsWith(CONVERSATIONS_PATH)) {
      changes.push({
        id: path.slice(CONVERSATIONS_PATH.length + 1),
        ...JSON.parse(String(init?.body)),
      });
      return Response.json({});
    }
    if (method === "GET" && path.endsWith("/routines"))
      return Response.json({ routines: [] });
    if (method === "GET" && path === CONVERSATIONS_PATH)
      return Response.json(conversationPage(roster));
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function draw(kind: Kind) {
  const summary = listed(kind.channel);
  serve(kind.from === "roster" ? [summary] : []);
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    conversationBotChange: true,
  } satisfies DeploymentCapabilities);
  if (kind.from === "bot-list")
    queryClient.setQueryData(channelKeys.byBot(LEDGER.id), {
      pages: [{ channels: [summary], nextCursor: null }],
      pageParams: [""],
    });
  // The screen's own rule for whether the head ends in the options (the conversation's route).
  const bot = optionsBotOf(kind.channel, kind.bot, true);
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <UndoProvider>
            {bot ? (
              <ConversationOptions bot={bot} channel={kind.channel} />
            ) : null}
            <SidePanelHost />
          </UndoProvider>
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({ routeTree: root, history });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, history };
}

function actions(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-action") ?? "");
}

for (const kind of KINDS)
  test(`${kind.name} has its options, with what the options always offered`, async () => {
    const { view } = draw(kind);
    fireEvent.click(
      await view.findByRole("button", { name: "Conversation options" }),
    );
    const menu = await view.findByRole("menu", { name: kind.menu });
    // Pin, and for anything but a main chat Move to… and Delete.
    const wanted =
      kind.menu === "Chat options" ? ["pin"] : ["pin", "move", "delete"];
    await waitFor(() =>
      expect(actions(menu)).toEqual(expect.arrayContaining(wanted)),
    );
    // Pin works, from the pin the list says, once the list is read.
    const pin = within(menu).getByRole("menuitem", {
      name: kind.menu === "Chat options" ? "Pin conversation" : "Pin",
    });
    await waitFor(() =>
      expect(pin.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(pin);
    await waitFor(() =>
      expect(changes).toEqual([{ id: kind.channel.id, pinned: true }]),
    );
  });

for (const kind of KINDS)
  test(`"All subthread options" opens ${kind.name} with its options open`, async () => {
    askForOptions(kind.channel.id);
    const { view } = draw(kind);
    await view.findByRole("menu", { name: kind.menu });
  });

test("an imported chat's Delete asks first, and its Back goes nowhere it didn't come from", async () => {
  const kind = KINDS.find((one) => one.channel.importedFrom) as Kind;
  const { view } = draw(kind);
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  // It came from no main chat: no Back to one, and no Participants, which bring Bots into a subthread.
  expect(actions(menu)).not.toContain("back");
  expect(actions(menu)).not.toContain("participants");
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: "Delete subthread" }),
  );
  const question = await view.findByRole("dialog", {
    name: "Delete subthread?",
  });
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("a subthread's Back to its Bot goes to the main chat it came from", async () => {
  const kind = KINDS.find((one) => one.channel.id === "sub-1") as Kind;
  const { view, history } = draw(kind);
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: "Back to Ledger" }),
  );
  await waitFor(() =>
    expect(history.location.pathname).toBe("/channel/main-ledger"),
  );
});

test("a conversation whose Bot the person no longer has offers nothing that opens that Bot", async () => {
  const kind = KINDS.find((one) => one.bot === undefined) as Kind;
  const { view } = draw(kind);
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Subthread options" });
  await waitFor(() => expect(actions(menu)).toContain("archive"));
  for (const opensTheBot of ["bot-settings", "routine", "tasks", "group"])
    expect(actions(menu)).not.toContain(opensTheBot);
});
