import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CONVERSATION_CALLS,
  type ConversationCall,
  type ConversationScene,
  CREATOR_STAYS,
  conversationWaitingRequests,
  DELETE_NOT_OWNER,
  DELETE_UNATTENDED,
  FILTERS,
  NOT_PINNED,
  NOT_STARTER,
} from "./settings-tool-cards-conversations.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * `manage_conversation`'s card in the conversation: the person's conversations listed as the sidebar
 * lists them, a rename and a delete waiting on the person with their own before and after (and the
 * delete's can't-undo), then what came of each, a group's people, and the server's refusals in its
 * own words. The transcript draws the same thing live and from history after a reload, so this is
 * both. The same calls are drawn in a real browser, beside the conversation list they change, by
 * settings-tool-cards-conversations-layout.test.tsx.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        requests: conversationWaitingRequests(),
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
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

function messagesOf(calls: readonly ConversationCall[]): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    ...(call.result === undefined
      ? []
      : [
          {
            id: `${call.id}-result`,
            role: "tool" as const,
            toolCallId: call.id,
            content: call.result,
          },
        ]),
  ]);
}

function draw(scene: ConversationScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          CONVERSATION_CALLS.filter((call) => call.scene === scene),
        )}
        restoring={false}
      />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/*
 * Every settings card is marked as one, an admin change card included: the end-to-end journey and
 * any surface that finds a settings card by its mark found every v4 card but this one (12 Dec 2026).
 */
const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

const waitingCards = async (view: ReturnType<typeof draw>) =>
  await view.findAllByRole("region", { name: "Waiting for your approval" });

test("the list reads as the sidebar lists it, pinned first, each row opening its conversation; a pin then shows the row pinned", async () => {
  const view = draw("conversations-list");
  await view.findByText("4 conversations");
  const [list, pinned] = cardsOf(view.container);
  if (!list || !pinned) throw new Error("no cards");
  const rows = [
    ...list.querySelectorAll<HTMLAnchorElement>("[data-conversation]"),
  ];
  expect(rows.map((row) => row.dataset.conversation)).toEqual([
    "conv-offsite",
    "conv-budget",
    "conv-launch",
    "conv-invoices",
  ]);
  // Each row opens its conversation, a group's at its own address.
  expect(rows[1]?.getAttribute("href")).toBe("/channel/conv-budget");
  expect(rows[2]?.getAttribute("href")).toBe("/group/conv-launch");
  // The one the Bot runs in is marked as the sidebar marks the open one.
  expect(rows[1]?.getAttribute("aria-current")).toBe("page");
  expect(rows[0]?.hasAttribute("data-pinned")).toBe(true);
  expect(within(list).getByText("Offsite venues in Lisbon")).toBeTruthy();

  const card = within(pinned);
  expect(
    card.getByText(
      'Pinned "Overdue invoices from Northwind" to the top of your list',
    ),
  ).toBeTruthy();
  expect(card.getByText("Changed")).toBeTruthy();
  expect(card.getByText("Conversation with Ledger")).toBeTruthy();
  const now = pinned.querySelector(
    "[data-conversation-now] [data-conversation]",
  );
  expect(now?.hasAttribute("data-pinned")).toBe(true);
  expect(now?.querySelector("[data-slot=pinned]")).toBeTruthy();
});

for (const redesign of [false, true])
  test(`a narrowed list says what it was narrowed by and shows what it found, ${redesign ? "in the new design's rows" : "as the sidebar lists it"}`, async () => {
    // The new design is on where the server offers it (useRedesign): its answer, already read.
    queryClient.setQueryData(
      deploymentKeys.redesign(currentOrganizationId()),
      redesign,
    );
    const view = draw("conversations-filtered");
    await view.findByText("1 conversation");
    const [card] = cardsOf(view.container);
    if (!card) throw new Error("no card");
    // The Bot in the title, each yes-or-no filter as a chip, in the list's order.
    expect(
      within(card).getByText(`Your conversations with ${FILTERS.bot}`),
    ).toBeTruthy();
    expect(
      [
        ...card.querySelectorAll<HTMLElement>("[data-filters] [data-filter]"),
      ].map((chip) => `${chip.dataset.filter}:${chip.dataset.value}`),
    ).toEqual(["unread:true", "shared:false", "needsInput:true"]);
    // What it found, opening its conversation, marked as the one the Bot runs in.
    const rows = [
      ...card.querySelectorAll<HTMLAnchorElement>("[data-conversation]"),
    ];
    expect(rows.map((row) => row.dataset.conversation)).toEqual([
      "conv-budget",
    ]);
    expect(rows[0]?.getAttribute("href")).toBe("/channel/conv-budget");
    expect(rows[0]?.getAttribute("aria-current")).toBe("page");
    // The new design draws its own list's row, led by the Bot's orb; today's, the sidebar's.
    expect(rows[0]?.querySelector(".bot-orb") !== null).toBe(redesign);
  });

test("a rename waits with its before and after, then the conversation reads by its new name; a rename by someone who didn't start it is refused in the route's words", async () => {
  const view = draw("conversations-rename");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  const asked = within(waiting);
  expect(
    asked.getByText(
      'Rename this conversation from "Q3 budget review" to "Q3 budget, final numbers"',
    ),
  ).toBeTruthy();
  expect(asked.getByText("What it would change")).toBeTruthy();
  expect(asked.getByTestId("before-after")).toBeTruthy();

  await view.findByText("In your list");
  const [renamed, refused] = cardsOf(view.container);
  if (!renamed || !refused) throw new Error("no cards");
  const card = within(renamed);
  expect(card.getByText("Changed")).toBeTruthy();
  const row = renamed.querySelector("[data-conversation-now]");
  expect(row?.textContent).toContain("Q3 budget, final numbers");

  expect(within(refused).getByText(NOT_STARTER)).toBeTruthy();
  expect(within(refused).getByText("Not changed")).toBeTruthy();
  expect(
    within(refused).getByText('Rename a conversation to "Launch"'),
  ).toBeTruthy();
});

test("a delete waits saying it can't be undone, once, and who loses it; then it's gone; one nobody asked for is refused", async () => {
  const view = draw("conversations-delete");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  const asked = within(waiting);
  expect(
    asked.getByText(
      'Delete "Launch plan with the field team" and all its messages for everyone in it',
    ),
  ).toBeTruthy();
  expect(waiting.querySelectorAll("[data-cant-undo]").length).toBe(1);
  expect(asked.getByText("You can't undo this.")).toBeTruthy();
  expect(asked.getByText("Raj Patel")).toBeTruthy();
  expect(asked.getByText("Loses access")).toBeTruthy();

  await view.findByText('Deleted "Launch plan with the field team"');
  const [deleted, refused] = cardsOf(view.container);
  if (!deleted || !refused) throw new Error("no cards");
  expect(within(deleted).getByText("Changed")).toBeTruthy();
  expect(
    within(deleted).getByText("Group conversation with Ledger and Scout"),
  ).toBeTruthy();
  // Gone, so there's no row to open.
  expect(deleted.querySelector("[data-conversation]")).toBeNull();

  expect(within(refused).getByText(DELETE_UNATTENDED)).toBeTruthy();
  expect(within(refused).getByText("Delete a conversation")).toBeTruthy();
});

test("its owner's delete for everyone waits naming who loses it; anybody else asking for it is refused, saying they can leave", async () => {
  const view = draw("conversations-delete-for-everyone");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  const asked = within(waiting);
  expect(
    asked.getByText(
      'Delete "Launch plan with the field team" for everyone in it',
    ),
  ).toBeTruthy();
  expect(waiting.querySelectorAll("[data-cant-undo]").length).toBe(1);
  expect(asked.getByText("Raj Patel")).toBeTruthy();
  expect(asked.getByText("Loses access")).toBeTruthy();

  await view.findByText(DELETE_NOT_OWNER);
  const refused = cardsOf(view.container).at(-1);
  if (!refused) throw new Error("no card");
  expect(within(refused).getByText("Not changed")).toBeTruthy();
  // What was asked says "for everyone", so the refusal reads against it.
  expect(
    within(refused).getByText("Delete a conversation for everyone"),
  ).toBeTruthy();
});

test("a group's people read as its People list says them; adding asks with who joins, then shows who's in it now; leaving as its starter is refused", async () => {
  const view = draw("conversations-group");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  expect(
    within(waiting).getByText(
      'Add Ana Souza to "Launch plan with the field team". They see everything said so far',
    ),
  ).toBeTruthy();
  expect(within(waiting).getByText("Joins")).toBeTruthy();

  await view.findByText(
    'Took Raj Patel out of "Launch plan with the field team"',
  );
  const [members, added, removed, refused] = cardsOf(view.container);
  if (!members || !added || !removed || !refused) throw new Error("no cards");

  const people = within(members);
  expect(
    people.getByText("People in Launch plan with the field team"),
  ).toBeTruthy();
  expect(people.getByText("You")).toBeTruthy();
  expect(people.getByText("Raj Patel")).toBeTruthy();
  expect(people.getByText("Started this group")).toBeTruthy();

  const now = (card: HTMLElement) =>
    [...card.querySelectorAll<HTMLElement>("[data-person]")].map(
      (row) => row.dataset.person,
    );
  expect(now(added)).toEqual([
    "dana.whitfield@northwind.example",
    "raj.patel@northwind.example",
    "ana.souza@northwind.example",
  ]);
  expect(within(added).getByText("Who's in it now")).toBeTruthy();
  expect(now(removed)).toEqual([
    "dana.whitfield@northwind.example",
    "ana.souza@northwind.example",
  ]);

  expect(within(refused).getByText(CREATOR_STAYS)).toBeTruthy();
  expect(within(refused).getByText("Leave a group")).toBeTruthy();
});

test("archiving shows the conversation where it went, unarchiving shows it back, and a moved pin shows every pin in its new order; moving one that isn't pinned is refused", async () => {
  const view = draw("conversations-archive");
  await view.findByText("Your pins now");
  const [archived, unarchived, moved, refused] = cardsOf(view.container);
  if (!archived || !unarchived || !moved || !refused)
    throw new Error("no cards");

  for (const card of [archived, unarchived, moved])
    expect(within(card).getByText("Changed")).toBeTruthy();
  // Each opens the conversation it changed.
  expect(
    archived
      .querySelector("[data-conversation-now] [data-conversation]")
      ?.getAttribute("href"),
  ).toBe("/channel/conv-invoices");
  expect(
    unarchived
      .querySelector("[data-conversation-now] [data-conversation]")
      ?.getAttribute("href"),
  ).toBe("/channel/conv-invoices");

  // Every pin in its new order, the one moved marked.
  const pins = [
    ...moved.querySelectorAll<HTMLElement>(
      "[data-pins-now] [data-conversation]",
    ),
  ].map((row) => row.dataset.conversation);
  expect(pins).toEqual(["conv-budget", "conv-offsite"]);
  expect(
    moved
      .querySelector("[data-conversation-now] [data-conversation]")
      ?.getAttribute("data-conversation"),
  ).toBe("conv-budget");

  expect(within(refused).getByText(NOT_PINNED)).toBeTruthy();
  expect(within(refused).getByText("Not changed")).toBeTruthy();
});

test("a Bot taking over a subthread, and handing it back, shows who drives it now with the subthread's row", async () => {
  // In the new design, whose rows say each conversation's state.
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  const view = draw("conversations-driver");
  await view.findByText('Took over "Pricing page draft" from Ledger');
  const [driven, takenOver, handedBack] = cardsOf(view.container);
  if (!driven || !takenOver || !handedBack) throw new Error("no cards");
  // Asked which subthreads the Bots are driving: the list says so in its title, caption and chip,
  // in the words of the list of subthreads' own filter, and its row opens the subthread.
  expect(within(driven).getByText("Your subthreads")).toBeTruthy();
  expect(within(driven).getByText("1 subthread")).toBeTruthy();
  expect(
    [
      ...driven.querySelectorAll<HTMLElement>("[data-filters] [data-filter]"),
    ].map((chip) => `${chip.dataset.filter}:${chip.dataset.value}`),
  ).toEqual(["driver:bot"]);
  expect(within(driven).getByText("Bots are driving")).toBeTruthy();
  // Each row says where it stands, as the server said it, in the new design's rows.
  expect(
    driven.querySelector<HTMLElement>("[data-conversation-state]")?.dataset
      .conversationState,
  ).toBe("working");
  expect(
    driven.querySelector("[data-conversation]")?.getAttribute("href"),
  ).toBe("/channel/conv-pricing");
  const driver = (card: HTMLElement) =>
    card.querySelector<HTMLElement>("[data-driver]")?.dataset.driver;
  expect(driver(takenOver)).toBe("person");
  expect(driver(handedBack)).toBe("bot");
  // The subthread's row opens it.
  expect(
    takenOver.querySelector("[data-conversation]")?.getAttribute("href"),
  ).toBe("/channel/conv-pricing");
  expect(
    within(handedBack).getByText('Handed "Pricing page draft" back to Ledger'),
  ).toBeTruthy();
});
