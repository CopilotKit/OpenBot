import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  PROACTIVITY_CALLS,
  type ProactivityCall,
  type ProactivityScene,
  proactivityWaitingRequests,
} from "./settings-tool-cards-proactivity.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Proactivity page, done by asking a Bot (`manage_bot`'s `read_proactivity`,
 * `teach_proactivity`, `rate_raised` and `turn_proactivity_back_on`), drawn in the conversation by
 * its card: waiting on the person with exactly the lines it would learn or the switch it would turn,
 * then as the page shows what came of it, from the result the server wrote. The transcript draws the
 * same thing live and from history after a reload, so this is both. The same calls are drawn in a
 * real browser beside the Proactivity page by settings-tool-cards-proactivity-layout.test.tsx.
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
        requests: proactivityWaitingRequests(),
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

function messagesOf(calls: readonly ProactivityCall[]): Message[] {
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

function draw(scene: ProactivityScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          PROACTIVITY_CALLS.filter((call) => call.scene === scene),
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

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-slot=bot-card]"),
];

test("teaching what's worth raising asks with the lines it would learn, then draws What it has learned as the page does", async () => {
  const view = draw("teach");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Teach Inbox Bot what's worth raising"),
  ).toBeTruthy();
  expect(
    waiting.getByText(
      "Teach Inbox Bot what's worth raising for you. It reads this every time it looks.",
    ),
  ).toBeTruthy();
  expect(waiting.getByText("Only raise invoices over $1,000.")).toBeTruthy();
  expect(waiting.getByText("Never raise newsletters.")).toBeTruthy();
  expect(waiting.getAllByText("New").length).toBe(2);

  await view.findByText("It learned");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "done",
    "done",
  ]);
  const [read, taught, rewritten, rated] = cards.map((card) => within(card));
  // A read changes nothing: its badge is the Bot's proactivity as it stands, never "Changed".
  expect(cards[0]?.querySelector("figcaption")?.textContent).toContain("On");
  expect(read?.queryByText("Changed")).toBeNull();
  expect(read?.getByText("Suggested next steps")).toBeTruthy();
  expect(read?.getByText("Acme's renewal quote expires Friday")).toBeTruthy();
  expect(read?.getByText("And 2 more on its page.")).toBeTruthy();
  expect(read?.getByText("What it has learned")).toBeTruthy();
  expect(read?.getByText("Open Proactivity")).toBeTruthy();
  // Its Findings, each with where it stands; one already under Suggested next steps isn't repeated.
  expect(
    [...(cards[0]?.querySelectorAll("[data-finding]") ?? [])].map((row) => [
      row.getAttribute("data-finding"),
      row.getAttribute("data-finding-state"),
    ]),
  ).toEqual([
    ["f4", "opened"],
    ["f5", "dismissed"],
  ]);
  expect(read?.getByText(/invoice 2231 is still open/)).toBeTruthy();
  /*
   * FOUND IN THE FUSED END-TO-END CHECK: the note keeps each point as a list item ("- Worth raising:
   * …"), and each row read with the dash in front of it, beside its bulb. A row is the point alone.
   */
  expect(
    read?.getByText('Worth raising: "The board pack moved to Thursday"', {
      exact: true,
    }),
  ).toBeTruthy();
  expect(view.queryAllByText(/^- /)).toEqual([]);

  expect(taught?.getAllByText("New").length).toBe(2);
  expect(rewritten?.getAllByText("Taken out").length).toBe(2);
  expect(rewritten?.getByText("Only raise invoices over $5,000.")).toBeTruthy();

  expect(rated?.getByText("Not useful")).toBeTruthy();
  expect(rated?.getByText(/Already knew/)).toBeTruthy();
  expect(
    rated?.getByText("It learned this wasn't worth raising."),
  ).toBeTruthy();
});

test("turning proactivity back on asks every time, is drawn as its switch, and says why it was refused in a routine", async () => {
  const view = draw("resume");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Turn Inbox Bot's proactivity back on"),
  ).toBeTruthy();
  expect(
    waiting.getByText(
      "Turning a Bot's proactivity back on lets it look and raise things for you without being asked, so it asks you every time.",
    ),
  ).toBeTruthy();
  // Asked every time: only once, or no.
  expect(
    waiting.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  await view.findByText("Proactivity is paused");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  const [read, resumed, unattended] = cards.map((card) => within(card));
  expect(cards[0]?.querySelector("figcaption")?.textContent).toContain(
    "Paused",
  );
  expect(
    read?.getByText(
      "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
    ),
  ).toBeTruthy();
  expect(
    resumed
      ?.getByRole("switch", { name: "Proactivity" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(resumed?.getByText("Open Proactivity")).toBeTruthy();
  expect(
    unattended?.getByText(
      /Turning a Bot's proactivity back on lets it look and raise things for you without being asked, so it only happens when you ask for it in a conversation\./,
    ),
  ).toBeTruthy();
});

test("an approval is titled with what it does to the Bot's proactivity, by its name", () => {
  const asks = (args: unknown, name?: string) =>
    approvalPhrase({
      toolRef: "openbot-settings/manage_bot",
      scope: "openbot-settings",
      args,
      ...(name
        ? { target: { change: { bot: { id: "b", name }, summary: "" } } }
        : {}),
    });
  expect(asks({ action: "teach_proactivity" }, "Inbox Bot")).toBe(
    "teach Inbox Bot what's worth raising",
  );
  expect(asks({ action: "rate_raised" }, "Inbox Bot")).toBe(
    "tell Inbox Bot whether what it raised was useful",
  );
  expect(asks({ action: "turn_proactivity_back_on" }, "Inbox Bot")).toBe(
    "turn Inbox Bot's proactivity back on",
  );
  expect(asks({ action: "turn_proactivity_back_on" })).toBe(
    "turn a Bot's proactivity back on",
  );
});
