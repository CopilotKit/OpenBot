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
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  DANA,
  NOT_ITS_OWN,
  RAJ,
  SHARED_CALLS,
  SHARED_REFUSAL,
  type SharedCall,
  type SharedScene,
  START_UNATTENDED,
  sharedWaitingRequests,
} from "./settings-tool-cards-shared-conversations.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * `manage_shared_conversation`'s card in the conversation, for every action the server takes (start,
 * add and take out a person, a pending person, handing it over, add and take out a Bot, and the
 * asker's stop, answer and allow or deny),
 * each drawn from the server's real answer: the approval card's before and after while it waits,
 * what is true once it's made, and every refusal in the server's own words. Then the organization's
 * Shared conversations switch, read and changed with its before and after. Drawn from history, as
 * after a reload; the live transcript draws the same calls the same way, from the same arguments and
 * output, so every Bot gets the card, built-in or connected over AG-UI.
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
        requests: sharedWaitingRequests(),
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

function messagesOf(calls: readonly SharedCall[]): Message[] {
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

function draw(scene: SharedScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          SHARED_CALLS.filter((call) => call.scene === scene),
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
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

const waitingCards = async (view: ReturnType<typeof draw>) =>
  await view.findAllByRole("region", { name: "Waiting for your approval" });

const peopleIn = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>("[data-person]")].map(
    (row) => row.dataset.person,
  );

test("starting one waits with its Bots, its people and who joins; then the new conversation opens at its address; in a routine it's refused in the server's words", async () => {
  const view = draw("shared-start");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  const asked = within(waiting);
  expect(asked.getAllByTestId("before-after").length).toBe(2);
  expect(asked.getByText("Joins")).toBeTruthy();

  const link = await view.findByRole("link", {
    name: /Shared conversation with Atlas/,
  });
  const [started, refused] = cardsOf(view.container).filter(
    (card) => card.dataset.state !== "waiting",
  );
  if (!started || !refused) throw new Error("no cards");
  expect(started.dataset.state).toBe("done");
  expect(started.contains(link)).toBe(true);
  expect(link.getAttribute("href")).toBe("/group/conv-shared");
  expect(peopleIn(started)).toContain(RAJ.email);

  expect(refused.dataset.state).toBe("refused");
  expect(within(refused).getByRole("alert").textContent).toBe(START_UNATTENDED);
});

test("adding someone waits with who joins, then shows who's in it now; taking someone out leaves the rest; refusals are the route's sentences", async () => {
  const view = draw("shared-people");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  expect(within(waiting).getByTestId("before-after")).toBeTruthy();
  expect(within(waiting).getByText("Joins")).toBeTruthy();

  await view.findAllByText("Who's in it now");
  const [added, removed, notStarter, unavailable] = cardsOf(
    view.container,
  ).filter((card) => card.dataset.state !== "waiting");
  if (!added || !removed || !notStarter || !unavailable)
    throw new Error("no cards");
  expect(peopleIn(added)).toContain(DANA.email);
  expect(peopleIn(removed)).not.toContain(RAJ.email);
  expect(within(removed).getByText("Leaves")).toBeTruthy();
  expect(within(notStarter).getByRole("alert").textContent).toBe(
    SHARED_REFUSAL.notStarter,
  );
  expect(within(unavailable).getByRole("alert").textContent).toBe(
    SHARED_REFUSAL.personUnavailable,
  );
});

test("adding a Bot shows its Bots now and who can ask it; the last Bot can't come out", async () => {
  const view = draw("shared-bots");
  await view.findByText("Bots in it now");
  const [added, lastBot] = cardsOf(view.container);
  if (!added || !lastBot) throw new Error("no cards");
  expect(
    [...added.querySelectorAll<HTMLElement>("[data-bot]")].map(
      (row) => row.dataset.bot,
    ),
  ).toEqual(["bot-atlas", "bot-scout"]);
  expect(within(added).getAllByText("Gains access").length).toBe(2);
  expect(within(lastBot).getByRole("alert").textContent).toBe(
    SHARED_REFUSAL.lastBot,
  );
});

test("the asker's stop, answer, allow and deny each say what comes of them; allowing waits on its own card; anyone else, and the Bot itself, are refused", async () => {
  const view = draw("shared-asker");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  expect(within(waiting).getByTestId("before-after")).toBeTruthy();

  await view.findAllByRole("status");
  const [stopped, notAsker, answered, allowed, denied, itsOwn] = cardsOf(
    view.container,
  ).filter((card) => card.dataset.state !== "waiting");
  if (!stopped || !notAsker || !answered || !allowed || !denied || !itsOwn)
    throw new Error("no cards");
  for (const card of [stopped, answered, allowed, denied]) {
    expect(card.dataset.state).toBe("done");
    // The server's change row, then the line saying what comes of it.
    expect(within(card).getByTestId("before-after")).toBeTruthy();
    expect(within(card).getByRole("status")).toBeTruthy();
  }
  expect(within(allowed).getByRole("status").textContent).toContain(
    "Allowed once",
  );
  expect(within(denied).getByRole("status").textContent).toContain("Denied");
  expect(within(notAsker).getByRole("alert").textContent).toBe(
    SHARED_REFUSAL.onlyAskerStop,
  );
  expect(within(itsOwn).getByRole("alert").textContent).toBe(NOT_ITS_OWN);
});

test("somebody who hasn't joined yet waits as 'Joins when they sign in' and is listed pending; handing it over waits with the owner before and after, then shows the new owner; anyone but the owner is refused", async () => {
  const view = draw("shared-owner");
  const [pendingAsk, ownerAsk] = await waitingCards(view);
  if (!pendingAsk || !ownerAsk) throw new Error("no approvals");
  expect(within(pendingAsk).getByTestId("before-after").textContent).toContain(
    "Joins when they sign in",
  );
  const ownerRow = within(ownerAsk).getByTestId("before-after");
  expect(ownerRow.textContent).toContain("Ana Souza");
  expect(ownerRow.textContent).toContain("Raj Patel");
  expect(within(ownerAsk).getByText("Changes")).toBeTruthy();

  await view.findAllByText("Who's in it now");
  const [added, handed, refused] = cardsOf(view.container).filter(
    (card) => card.dataset.state !== "waiting",
  );
  if (!added || !handed || !refused) throw new Error("no cards");
  const row = (card: HTMLElement, email: string) => {
    const found = card.querySelector<HTMLElement>(`[data-person="${email}"]`);
    if (!found) throw new Error(`no row for ${email}`);
    return within(found);
  };
  expect(peopleIn(added)).toContain("lena.koch@northwind.example");
  const lena = row(added, "lena.koch@northwind.example");
  expect(lena.getByText("Pending")).toBeTruthy();
  expect(lena.getByText("Joins when they sign in")).toBeTruthy();
  expect(
    row(added, "ana.souza@northwind.example").getByText("Owner"),
  ).toBeTruthy();

  expect(handed.dataset.state).toBe("done");
  expect(row(handed, RAJ.email).getByText("Owner")).toBeTruthy();
  expect(handed.textContent).toContain(
    "Ana Souza stays in it, and can leave it now.",
  );
  expect(
    row(handed, "ana.souza@northwind.example").queryByText("Owner"),
  ).toBeNull();
  expect(within(refused).getByRole("alert").textContent).toBe(
    SHARED_REFUSAL.handOverOwnerOnly,
  );
});

test("the organization's Shared conversations switch reads on, waits with On to Off, then is changed", async () => {
  const view = draw("shared-switch");
  const [waiting] = await waitingCards(view);
  if (!waiting) throw new Error("no approval");
  const row = within(waiting).getByTestId("before-after");
  expect(row.textContent).toContain("On");
  expect(row.textContent).toContain("Off");
  expect(within(waiting).getByText("Shared conversations")).toBeTruthy();

  // The waiting card's headline and the changed card's title say the same.
  await view.findAllByText("Shared conversations: Off");
  const [read, changed] = cardsOf(view.container).filter(
    (card) => card.dataset.state !== "waiting",
  );
  if (!read || !changed) throw new Error("no cards");
  expect(within(read).getByText("Shared conversations")).toBeTruthy();
  expect(changed.dataset.state).toBe("done");
  expect(within(changed).getByTestId("before-after").textContent).toContain(
    "Off",
  );
});
