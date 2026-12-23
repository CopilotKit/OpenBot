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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { getGetBotRoutineTestResponseMock } from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import { queryClient } from "@/query-client";
import { approvalPhrase } from "../../shared/tool-name";
import { approvalInboxResponse } from "./approvals-api";
import {
  BUILD_ASKS,
  CALLS,
  CATALOGUE,
  type Call,
  EVENT_CALLS,
  FROM_EVENT,
  FROM_EVENT_CHANGE,
  ONLY_IF_CALLS,
  ONLY_IF_CHANGE,
  WITH_ONLY_IF,
  waitingRequests,
} from "./settings-tool-cards-build-bot-routine.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A routine drafted, changed and tested in the conversation by `build_bot_routine`'s own card, as
 * Bot Admin's Routines & triggers draws it: the routine with its name, when and what, where it posts
 * and its draft note; a description that isn't a routine, in the screen's words; where it posts,
 * before and after; and a test, started then ended, in the screen's own result panel. Each draft,
 * change and test asks every time, offering only Allow once and Deny. A change the person isn't
 * allowed to make is refused at once with the reason, and no card asks. The transcript draws the same
 * thing live and from history after a reload.
 */

process.env.TZ = "America/Los_Angeles";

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

function draw(calls: readonly Call[]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(calls)}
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

/** Every waiting call's approval card, once each has drawn. */
function waitingCards(
  view: ReturnType<typeof draw>,
  calls: readonly Call[],
): Promise<HTMLElement[]> {
  return waitFor(() => {
    const cards = view.getAllByRole("region", {
      name: "Waiting for your approval",
    });
    expect(cards).toHaveLength(
      calls.filter((call) => call.state === "waiting").length,
    );
    return cards;
  });
}

test("a draft, a change and a test each ask every time, offering only Allow once and Deny", async () => {
  const view = draw(CALLS);
  const waiting = await waitingCards(view, CALLS);
  expect(
    waiting.map(
      (card) =>
        card
          .querySelector("[data-build-bot-routine-approval]")
          ?.getAttribute("data-build-bot-routine-approval") ?? null,
    ),
  ).toEqual(["draft", "test"]);
  for (const card of waiting) {
    expect(
      within(card)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["Allow once", "Deny"]);
    expect(within(card).getByText(BUILD_ASKS)).toBeTruthy();
  }
  // Each asks in the person's words, naming the Bot.
  const asks = (action: string) =>
    approvalPhrase({
      toolRef: "openbot-settings/build_bot_routine",
      scope: "openbot-settings",
      args: { action },
      target: { change: { bot: { id: "sales-desk", name: "Sales desk" } } },
    });
  expect(asks("draft")).toBe("draft a routine for Sales desk");
  expect(asks("change")).toBe("change a routine on Sales desk");
  expect(asks("test")).toBe("test a routine on Sales desk");
  expect(asks("from_event")).toBe(
    "draft a trigger for Sales desk from a connector event",
  );
});

test("a trigger from a connector event asks every time, showing the routine and what starts it", async () => {
  const view = draw(EVENT_CALLS);
  const [card] = await waitingCards(view, EVENT_CALLS);
  const asking = card as HTMLElement;
  expect(
    asking
      .querySelector("[data-build-bot-routine-approval]")
      ?.getAttribute("data-build-bot-routine-approval"),
  ).toBe("from_event");
  expect(
    within(asking)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["Allow once", "Deny"]);
  const lines = [...asking.querySelectorAll("[data-testid=before-after]")].map(
    (line) => line.textContent ?? "",
  );
  for (const change of FROM_EVENT_CHANGE.changes)
    expect(lines.some((line) => line.includes(change.after))).toBe(true);
});

test("the apps that can start a routine, and a trigger drafted from Gmail's new email, as More triggers draws them", async () => {
  const view = draw(EVENT_CALLS);
  await waitFor(() =>
    expect(
      view.container.querySelector("[data-row=built-bot-routine]"),
    ).not.toBeNull(),
  );
  const cards = cardsOf(view.container);
  const events = cards.find((card) =>
    card.querySelector("[data-row=routine-event-app]"),
  ) as HTMLElement;
  // Each app by its name, with its events, and the server's note where the person can't use them yet.
  const apps = [
    ...events.querySelectorAll<HTMLElement>("[data-row=routine-event-app]"),
  ];
  expect(apps.map((app) => app.dataset.appId)).toEqual(
    CATALOGUE.apps.map((app) => app.appId),
  );
  expect(apps[0]?.textContent).toContain(CATALOGUE.apps[0]?.events[0]?.name);
  expect(apps[0]?.querySelector("[data-events-note]")).toBeNull();
  expect(apps[1]?.querySelector("[data-events-note]")?.textContent).toBe(
    CATALOGUE.apps[1]?.note ?? "",
  );
  expect(events.dataset.state).toBe("done");

  // The trigger: drafted, paused, its note from the app, and what changed before and after.
  const drafted = cards.at(-1) as HTMLElement;
  expect(drafted.dataset.state).toBe("done");
  const routine = drafted.querySelector(
    "[data-row=built-bot-routine]",
  ) as HTMLElement;
  expect(routine.dataset.itemState).toBe("paused");
  expect(routine.hasAttribute("data-item-draft")).toBe(true);
  expect(routine.querySelector("[data-draft-note]")?.textContent).toContain(
    FROM_EVENT.startedBy?.appTitle ?? "",
  );
  expect(routine.querySelector("[data-posts-in]")?.textContent).toBe(
    FROM_EVENT.destination.words,
  );
  const lines = [...drafted.querySelectorAll("[data-testid=before-after]")].map(
    (line) => line.textContent ?? "",
  );
  expect(lines.some((line) => line.includes("Drafted, paused"))).toBe(true);
  expect(
    lines.some((line) =>
      line.includes(FROM_EVENT_CHANGE.changes[1]?.after ?? ""),
    ),
  ).toBe(true);
});

test("drafted, not a routine, changed, tested and its result read as Routines & triggers draws them", async () => {
  const view = draw(CALLS);
  await view.findAllByText("Open the test conversation");
  const [drafted, nothing, changed, started, result, refused] = cardsOf(
    view.container,
  );
  // A description that drafted nothing reads as not done.
  expect(
    [drafted, nothing, changed, started, result, refused].map(
      (card) => card?.dataset.state,
    ),
  ).toEqual(["done", "refused", "done", "done", "done", "refused"]);

  // Drafted: the routine, paused, with where it posts and the note to test it and turn it on.
  const routine = drafted?.querySelector(
    "[data-row=built-bot-routine]",
  ) as HTMLElement;
  expect(routine.dataset.itemState).toBe("paused");
  expect(routine.hasAttribute("data-item-draft")).toBe(true);
  expect(routine.querySelector("[data-draft-note]")).not.toBeNull();
  expect(routine.querySelector("[data-posts-in]")?.textContent).toBe(
    "New thread each run",
  );
  expect(
    within(drafted as HTMLElement)
      .getByText("Open Routines")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/bots/sales-desk/routines");

  // A description that isn't a routine makes nothing, and says so.
  expect(
    nothing
      ?.querySelector("[data-draft-outcome]")
      ?.getAttribute("data-draft-outcome"),
  ).toBe("notRoutine");
  expect(nothing?.querySelector("[data-row=built-bot-routine]")).toBeNull();
  // Its badge says nothing was drafted, never a green "Drafted" over "Nothing drafted".
  const badges = [...(nothing?.querySelectorAll("figcaption *") ?? [])]
    .filter((node) => node.children.length === 0)
    .map((node) => node.textContent);
  expect(badges).toContain("Not drafted");
  expect(badges).not.toContain("Drafted");

  // Where it posts, before and after.
  expect(changed?.querySelector("[data-posts-in]")?.textContent).toBe(
    "One conversation per deal",
  );
  const line = changed?.querySelector("[data-testid=before-after]");
  expect(line?.textContent).toContain("New thread each run");
  expect(line?.textContent).toContain("One conversation per deal");

  // A test started is running; read back, it ran, with what it started with and the writes simulated.
  expect(
    started
      ?.querySelector("[data-test-status]")
      ?.getAttribute("data-test-status"),
  ).toBe("running");
  const ended = getGetBotRoutineTestResponseMock().test;
  const panel = result?.querySelector("[data-test-status]") as HTMLElement;
  expect(panel.dataset.testStatus).toBe("succeeded");
  expect(panel.textContent).toContain(ended.input);
  expect(panel.textContent).toContain(ended.gate.words);
  expect(panel.querySelector("[data-simulated-writes]")?.textContent).toContain(
    "2",
  );
  expect(
    panel.querySelector("[data-test-conversation]")?.getAttribute("href"),
  ).toBe(`/channel/${ended.conversationId}`);

  // Refused at once in the server's own words, with no card asking first.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
  );
});

test("a card drawn again from history is the same card", async () => {
  const finished = CALLS.filter((call) => call.state !== "waiting");
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(finished);
  await first.findAllByText("Open the test conversation");
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(finished);
  await again.findAllByText("Open the test conversation");
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(finished.length);
});

test("an Only if change asks every time with the condition before and after, and the saved routine shows it", async () => {
  const view = draw(ONLY_IF_CALLS);
  const [card] = await waitingCards(view, ONLY_IF_CALLS);
  const asking = card as HTMLElement;
  expect(
    asking
      .querySelector("[data-build-bot-routine-approval]")
      ?.getAttribute("data-build-bot-routine-approval"),
  ).toBe("change");
  expect(
    within(asking)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["Allow once", "Deny"]);
  const asked = [...asking.querySelectorAll("[data-testid=before-after]")].map(
    (line) => line.textContent ?? "",
  );
  const [only] = ONLY_IF_CHANGE.changes;
  expect(
    asked.some(
      (line) =>
        line.includes(only?.before ?? "?") && line.includes(only?.after ?? "?"),
    ),
  ).toBe(true);

  // Saved: the routine's card shows its condition in the server's words.
  const saved = await waitFor(() => {
    const found = view.container.querySelector(
      "[data-row=built-bot-routine] [data-only-if]",
    );
    if (!found) throw new Error("not drawn yet");
    return found;
  });
  expect(saved.textContent).toContain(WITH_ONLY_IF.onlyIf?.words ?? "?");
});

test("an app's events and a trigger drawn again from history are the same cards", async () => {
  const finished = EVENT_CALLS.filter((call) => call.state !== "waiting");
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const drawnFully = async (view: ReturnType<typeof draw>) =>
    waitFor(() => {
      expect(cardsOf(view.container)).toHaveLength(finished.length);
      expect(
        view.container.querySelector("[data-row=built-bot-routine]"),
      ).not.toBeNull();
    });
  const first = draw(finished);
  await drawnFully(first);
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(finished);
  await drawnFully(again);
  expect(markup(again.container)).toEqual(before);
});
