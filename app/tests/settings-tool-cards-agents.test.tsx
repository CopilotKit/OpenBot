import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CALLS,
  type Call,
  type Scene,
  waitingRequests,
} from "./settings-tool-cards-agents.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The agents a person's Bots work on or hand work to, changed by asking a Bot (`manage_agents`),
 * drawn in the conversation by its own card: waiting on the person with a Bot's agents before and
 * after, in order, or the agent it removes; then as what came of it, from the result the server
 * wrote. The transcript draws the same thing live and from history after a reload, so this is both.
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
        requests: waitingRequests(),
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

function messagesOf(calls: readonly Call[]): Message[] {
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
            name: "mcp__openbot-settings__manage_agents",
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

function draw(scene: Scene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(CALLS.filter((call) => call.scene === scene))}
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

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-slot=bot-card]"),
];

/** The scene's cards once every one is drawn. */
const waitForCards = (container: HTMLElement, count: number) =>
  waitFor(() => {
    const cards = cardsOf(container);
    if (cards.length !== count) throw new Error(`${cards.length} cards`);
    return cards;
  });

const namesIn = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) => item.querySelector("[data-slot=item-title]")?.textContent);

test("choosing a Bot's agents asks every time with its agents now and after, in order, then draws them as they run", async () => {
  const view = draw("delegation");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Change which agents Scout works with"),
  ).toBeTruthy();
  expect(namesIn(waiting.getByRole("list", { name: "Now" }))).toEqual([
    "OpenBot",
  ]);
  expect(namesIn(waiting.getByRole("list", { name: "After" }))).toEqual([
    "Research desk",
    "Pipeline analyst",
  ]);
  // Asked every time: only once, or no.
  expect(
    waiting.queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();

  await view.findByRole("link", { name: "Open Setup" });
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done", "refused"]);
  const [done, unattended] = cards.map((card) => within(card));
  expect(
    namesIn(
      done?.getByRole("list", { name: "Agents it works with" }) as HTMLElement,
    ),
  ).toEqual(["Research desk", "Pipeline analyst"]);
  expect(
    done?.getByRole("link", { name: "Open Setup" }).getAttribute("href"),
  ).toBe("/bots/bot_scout/setup");
  // The Bot whose agents changed heads the card.
  expect(cards[0]?.textContent).toContain("Scout");
  expect(unattended?.getByRole("status").textContent).toContain(
    "Nobody asked here",
  );
});

test("putting a Bot back to the default asks with Default as how it works after, then draws it as the default", async () => {
  const view = draw("default");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Put Scout back to how it works by default"),
  ).toBeTruthy();
  // How it works, before and after: the default is the after state, said as the default.
  const rows = waiting.getAllByTestId("before-after");
  expect(rows.length).toBe(1);
  expect(rows[0]?.textContent).toContain("Hands work to its agents");
  expect(rows[0]?.textContent).toContain("Default: hands work to its agents");
  expect(
    waiting.queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();

  await view.findByRole("link", { name: "Open Setup" });
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done"]);
  expect(cards[0]?.textContent).toContain("Back to the default.");
});

test("removing an agent asks every time with the agent struck through, then draws it removed", async () => {
  const view = draw("delete");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Remove the agent Old helper")).toBeTruthy();
  expect(waiting.getAllByText(/You can't undo this\./).length).toBe(1);
  expect(
    waiting.queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();
  // Who it reached, as the server counted it, said once: never a fixed "Bots … stopped." over it.
  const cards = await waitForCards(view.container, 1);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done"]);
  const card = within(cards[0] as HTMLElement);
  expect(card.getAllByText("No Bot works with it.").length).toBe(1);
  expect(card.queryByText(/stopped/)).toBeNull();
  const removed = cards[0]?.querySelector("[data-agent-id=agent_old]");
  expect(removed).toBeTruthy();
});

test("a change draws its before and after; sharing with everyone waits; a member's refusal is the route's own sentence", async () => {
  const view = draw("change");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Share the agent Research desk with everyone's Bots"),
  ).toBeTruthy();
  expect(waiting.getByText("Who can use it")).toBeTruthy();
  const cards = await waitForCards(view.container, 2);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done", "refused"]);
  const [renamed, member] = cards.map((card) => within(card));
  // Who it reached, as the server counted it.
  expect(
    renamed?.getAllByText("1 Bot works with it and uses it as changed.").length,
  ).toBe(1);
  const rows = renamed?.getAllByTestId("before-after") ?? [];
  expect(rows.length).toBe(1);
  expect(rows[0]?.textContent).toContain("Researcher");
  expect(rows[0]?.textContent).toContain("Research desk");
  expect(member?.getByRole("status").textContent).toBe(
    "Only an admin can share an agent with everyone. Keep it private to use it with your own Bots.",
  );
});

test("reads draw the agents as rows, and one agent with what it is, asking nobody", async () => {
  const view = draw("reads");
  await view.findAllByText(
    "Reads the sales pipeline and forecasts the quarter.",
  );
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done", "done"]);
  const [list, one] = cards;
  expect(
    [...(list?.querySelectorAll("[data-agent-id]") ?? [])].map(
      (row) => (row as HTMLElement).dataset.agentId,
    ),
  ).toEqual(["agent_research", "agent_pipeline", "agent_openbot"]);
  expect(one?.querySelector("[data-agent-id=agent_pipeline]")).toBeTruthy();
  expect(one?.textContent).toContain(
    "https://agents.northwind.example/pipeline/ag-ui",
  );
  // Nothing waits on the person for a read.
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
});
