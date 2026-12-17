import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { NO_BREAK } from "@openbot/shared/time-text";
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
  BOT_ADMIN_ASKS,
  CALLS,
  type Call,
  waitingRequests,
} from "./settings-tool-cards-bot-routines.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's routines and triggers, drawn in the conversation by `manage_bot_routines`'s own card, as
 * Bot Admin's Routines & triggers lists them: the list, each with its kind, what it does, where it
 * stands and who set it up; a pause waiting on the person with its state before and after, then the
 * row once it ran; a refusal in the server's words; and one trigger's run history, a skipped run and
 * its reason included. The transcript draws the same thing live and from history after a reload.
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

test("the list, a pause waiting and done, a refusal and a run history read as Routines & triggers draws them", async () => {
  const view = draw(CALLS);
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const body = waiting.querySelector("[data-bot-routines-approval=pause]");
  expect(body?.textContent).toContain(
    `Pause Maya Chen's routine "Monday pipeline review" on Sales desk`,
  );
  expect(body?.textContent).toContain("On");
  expect(body?.textContent).toContain("Paused");
  // A Bot Admin change asks every time: only Allow once and Deny, never a standing answer.
  expect(
    within(waiting)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["Allow once", "Deny"]);
  expect(within(waiting).getByText(BOT_ADMIN_ASKS)).toBeTruthy();

  await view.findByText("Run history");
  const [list, paused, refused, history] = cardsOf(view.container);
  expect(
    [list, paused, refused, history].map((card) => card?.dataset.state),
  ).toEqual(["done", "done", "refused", "done"]);

  // Every item of the Bot, in the prototype's words, with who set it up.
  const rows = [...(list?.querySelectorAll("[data-row=bot-routine]") ?? [])];
  expect(rows.map((row) => row.getAttribute("data-item-kind"))).toEqual([
    "routine",
    "goal",
    "trigger",
  ]);
  expect(rows[0]?.textContent).toContain(
    // Dates and times never break inside (@openbot/shared/time-text).
    `Last ran Dec${NO_BREAK}7 · Next run Mon${NO_BREAK}Dec${NO_BREAK}14, 8:00${NO_BREAK}AM · Set up by Maya Chen`,
  );
  expect(rows[2]?.getAttribute("data-item-state")).toBe("paused");
  // Opens the Bot's Routines, with the link every settings card uses.
  expect(
    within(list as HTMLElement)
      .getByText("Open Routines")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/bots/sales-desk/routines");

  // Paused: the row as it stands now.
  expect(
    paused
      ?.querySelector("[data-row=bot-routine]")
      ?.getAttribute("data-item-state"),
  ).toBe("paused");

  // Refused in the server's own words.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "Only this Bot's owner, its Bot admins and organization admins can manage its routines.",
  );

  // The trigger's runs, newest first: the skipped one says why.
  const runs = within(history as HTMLElement).getByRole("list", {
    name: "Run history",
  });
  expect(
    [...runs.querySelectorAll("li")].map((run) =>
      run.getAttribute("data-run-status"),
    ),
  ).toEqual(["skipped", "succeeded"]);
  expect(runs.textContent).toContain("The condition was no.");
});

test("a card drawn again from history is the same card", async () => {
  const finished = CALLS.filter((call) => call.state !== "waiting");
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(finished);
  await first.findByText("Run history");
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(finished);
  await again.findByText("Run history");
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(finished.length);
});
