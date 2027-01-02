import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type ConversationEndings,
  conversationEndings,
} from "@openbot/shared/conversation-actions";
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
import type { ReactNode } from "react";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { rowOptions } from "@/components/redesign-shell/subthread-list/row";
import { listRow } from "@/components/redesign-shell/subthread-list/rows";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import { GroupOptions } from "@/components/shared-conversation/group-options";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { conversationEndingsOf } from "@/lib/channels/delete";
import {
  type AgentChannel,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { groupKeys } from "@/lib/groups";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

// It reads a directory tree and draws each menu: 5x its slowest test, at least 15 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * DELETE AND LEAVE ARE OFFERED BY ONE RULE, IN EVERY MENU, FOR EVERY KIND OF CONVERSATION.
 *
 * A Bot's main chat never offers Delete: the server refuses deleting it by every path
 * (deleteConversation, 409). Every other kind offers Delete to whoever owns it, as every conversation
 * did before main chats: a subthread, an older conversation, one imported from ChatGPT, Claude or
 * Grok, a group, a shared one. Anybody else in it has Leave in Delete's place, and the owner of a
 * shared one has Leave beside Delete.
 *
 * FOUND ON 31 DEC 2026: the server took a main chat's delete and every menu offered it, because each
 * menu had its own Delete. FOUND AGAIN ON 2 JAN 2027: a group's options drew Delete by a rule of
 * their own, and the check that every menu asks the rule looked for one function's name in each
 * file, so a menu that asked the same question in other words failed it, and one that named the
 * function but answered differently would have passed.
 *
 * So the rule is said once (`conversationEndings`, shared/conversation-actions.ts), and this test
 * holds every menu of the new design to its answer for every kind in KINDS: the subthread list's row
 * and a phone's held row, the options at the top of a conversation, and a group's options. A new kind
 * goes in KINDS; a new menu that draws the Delete question has to read the rule. OpenBot Mobile's
 * menus are held to the same rule for the same kinds, by name, in
 * mobile/tests/conversation-endings.test.ts, so a kind added here goes there too.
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

const ME = "person-me";
const LEDGER = { id: "ledger", name: "Ledger" };
const SCOUT = { id: "scout", name: "Scout" };

type Kind = {
  name: string;
  channel: AgentChannel;
  /** What the list says of it: who owns it, and whether others are in it. */
  owner: boolean | undefined;
  /** The menu at the top of it, once opened: a group's, or a conversation's with one Bot. */
  head: "conversation" | "group";
  /** What the rule gives it, said here by hand so a change to the rule shows up as one. */
  ends: ConversationEndings;
};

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

const NONE = { delete: false, leave: false };
const DELETE = { delete: true, leave: false };
const LEAVE = { delete: false, leave: true };
const BOTH = { delete: true, leave: true };

const KINDS: Kind[] = [
  {
    name: "a Bot's main chat",
    channel: conversation({ id: "main-ledger", main: true }),
    owner: true,
    head: "conversation",
    ends: NONE,
  },
  {
    name: "a subthread",
    channel: conversation({ id: "sub-1", originConversationId: "main-ledger" }),
    owner: true,
    head: "conversation",
    ends: DELETE,
  },
  {
    name: "an older conversation, from before main chats",
    channel: conversation({ id: "older-1" }),
    owner: true,
    head: "conversation",
    ends: DELETE,
  },
  {
    name: "a chat imported from ChatGPT",
    channel: conversation({
      id: "imported-1",
      importedFrom: {
        source: "chatgpt",
        sourceName: "ChatGPT",
        importedAt: "2026-12-20T10:00:00.000Z",
      },
    }),
    owner: true,
    head: "conversation",
    ends: DELETE,
  },
  {
    name: "a conversation from a server that doesn't say who owns it",
    channel: conversation({ id: "unsaid-1" }),
    owner: undefined,
    head: "conversation",
    ends: DELETE,
  },
  {
    name: "a group of Bots the person started",
    channel: conversation({
      id: "group-own",
      agentIds: [LEDGER.id, SCOUT.id],
      originConversationId: "main-ledger",
    }),
    owner: true,
    head: "group",
    ends: DELETE,
  },
  {
    name: "a group of Bots somebody else owns",
    channel: conversation({
      id: "group-theirs",
      agentIds: [LEDGER.id, SCOUT.id],
    }),
    owner: false,
    head: "group",
    ends: LEAVE,
  },
  {
    name: "a shared conversation the person owns",
    channel: conversation({ id: "shared-own", shared: true }),
    owner: true,
    head: "group",
    ends: BOTH,
  },
  {
    name: "a shared conversation somebody else owns",
    channel: conversation({ id: "shared-theirs", shared: true }),
    owner: false,
    head: "group",
    ends: LEAVE,
  },
];

function listed(kind: Kind): ChannelSummary {
  return {
    ...kind.channel,
    summary: "Quarterly close checklist",
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...(kind.owner === undefined
      ? {}
      : { owner: kind.owner, canRename: kind.owner }),
  } as ChannelSummary;
}

/** What a menu offers of the two, by its rows' keys. */
function endsOf(keys: readonly string[]): ConversationEndings {
  return {
    delete: keys.includes("delete") || keys.includes("remove"),
    leave: keys.includes("leave"),
  };
}

for (const kind of KINDS)
  test(`the rule gives ${kind.name} ${JSON.stringify(kind.ends)}`, () => {
    expect(
      conversationEndings({
        main: kind.channel.main,
        shared: kind.channel.shared,
        owner: kind.owner,
      }),
    ).toEqual(kind.ends);
    expect(conversationEndingsOf(listed(kind))).toEqual(kind.ends);
  });

const nothing = () => {};
for (const kind of KINDS)
  test(`the subthread list's menu and a phone's held row offer ${kind.name} what the rule gives`, () => {
    const keys = rowOptions({
      row: listRow(listed(kind)),
      group: "rest",
      index: 0,
      pins: 0,
      canMove: false,
      archive: true,
      actions: {
        address: (row) => ({
          to: "/channel/$channelId",
          params: { channelId: row.id },
        }),
        open: nothing,
        followed: nothing,
        togglePin: nothing,
        rename: nothing,
        options: nothing,
        archive: nothing,
        leave: nothing,
        remove: nothing,
        shift: nothing,
      },
    }).map((option) => option.key);
    expect(endsOf(keys)).toEqual(kind.ends);
  });

function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).split("?")[0] ?? "";
    if (path.endsWith("/routines")) return Response.json({ routines: [] });
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function draw(kind: Kind) {
  serve();
  const summary = listed(kind);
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
  queryClient.setQueryData(channelKeys.byBot(LEDGER.id), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    LEDGER,
    SCOUT,
  ] as never);
  queryClient.setQueryData(authKeys.currentUser(), { id: ME } as never);
  // Who is in it, as a group's screen reads them: the person, marked its owner or not.
  queryClient.setQueryData(groupKeys.detail(kind.channel.id), {
    people: [{ userId: ME, creator: kind.owner === true }],
  } as never);
  const menu: ReactNode =
    kind.head === "group" ? (
      <GroupOptions
        channel={kind.channel}
        shared={kind.channel.shared === true}
      />
    ) : (
      <ConversationOptions bot={LEDGER} channel={kind.channel} />
    );
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <UndoProvider>
            {menu}
            <SidePanelHost />
          </UndoProvider>
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

for (const kind of KINDS)
  test(`the options at the top of ${kind.name} offer what the rule gives`, async () => {
    const view = draw(kind);
    fireEvent.click(
      await view.findByRole("button", { name: "Conversation options" }),
    );
    const menu = await view.findByRole("menu");
    // Pin is in every one of these menus.
    await waitFor(() =>
      expect(menu.querySelector('[data-action="pin"]')).not.toBeNull(),
    );
    await waitFor(() =>
      expect(
        endsOf(
          within(menu)
            .getAllByRole("menuitem")
            .map((item) => item.getAttribute("data-action") ?? ""),
        ),
      ).toEqual(kind.ends),
    );
  });

test("every menu that asks the Delete question reads the one rule", () => {
  const src = join(import.meta.dir, "..", "src");
  const own = join(
    src,
    "components",
    "channels",
    "delete-conversation-dialog.tsx",
  );
  const unguarded: string[] = [];
  for (const file of new Bun.Glob("**/*.tsx").scanSync(src)) {
    const path = join(src, file);
    if (path === own) continue;
    const text = readFileSync(path, "utf8");
    if (
      text.includes("<DeleteConversationDialog") &&
      !/\b(conversationEndingsOf|mayDeleteConversation)\(/.test(text)
    )
      unguarded.push(relative(src, path));
  }
  expect(unguarded).toEqual([]);
});
