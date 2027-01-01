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
import { instructionsDiff } from "@/components/settings-tools/manage-chief-of-staff-card";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CHIEF_OF_STAFF_CALLS,
  type ChiefOfStaffCall,
  chiefOfStaffWaitingRequests,
} from "./settings-tool-cards-chief-of-staff.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The person's Chief of Staff, read and changed by asking a Bot (`manage_chief_of_staff`), drawn in the
 * conversation by its own card: its status, what it closed and its instructions in the words and rows
 * of its pages; a change waiting on the person with the lines that change; what came of each change;
 * and a refusal in the server's words. The transcript draws the same thing live and from history
 * after a reload, so this is both. The same calls are drawn in a real browser, beside the screens, by
 * settings-tool-cards-chief-of-staff-layout.test.tsx.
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
        requests: chiefOfStaffWaitingRequests(),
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

function messagesOf(calls: readonly ChiefOfStaffCall[]): Message[] {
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
            name: "mcp__openbot-settings__manage_chief_of_staff",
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

/** The conversation, as it is drawn live and from history after a reload. */
function draw(scene: ChiefOfStaffCall["scene"]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          CHIEF_OF_STAFF_CALLS.filter((call) => call.scene === scene),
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
const sections = (card: HTMLElement) =>
  [...card.querySelectorAll("[data-section]")].map((one) =>
    one.getAttribute("data-section"),
  );
const linksIn = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLAnchorElement>("[data-screen-link]")].map(
    (link) => [link.textContent, link.getAttribute("href")],
  );

test("its status, what it closed and its instructions read as its pages do", async () => {
  const view = draw("reads");
  await view.findByText("Raised 1, held back 2");
  const [status, closed, instructions] = cardsOf(view.container);
  if (!status || !closed || !instructions) throw new Error("missing a card");

  // Status: the page's sections, in its words.
  expect(sections(status)).toEqual([
    "Schedule",
    "Its Bot",
    "Instructions",
    "Bots it covers",
    "Connectors it reads",
  ]);
  const page = within(status);
  // Not paused, OpenBot's own, as its page's Pause switch and Bot chooser say.
  expect(
    status.querySelector('[data-setting="Pause"] [data-value]')?.textContent,
  ).toBe("Off");
  expect(
    status.querySelector(
      '[data-setting="Which Bot is your Chief of Staff"] [data-value]',
    )?.textContent,
  ).toBe("OpenBot's own");
  // The apps it reads: each on or off, and a cut-off connection says where to reconnect.
  const apps = status.querySelector('[data-section="Connectors it reads"]');
  expect(
    [...(apps?.querySelectorAll("[data-own]") ?? [])].map((row) => [
      row.getAttribute("data-own"),
      row.querySelector('[data-slot="item-actions"]')?.textContent,
    ]),
  ).toEqual([
    ["gmail", "On"],
    ["googledrive", "Off"],
    ["slack", "Needs reconnecting"],
  ]);
  expect(apps?.querySelector('[data-own="slack"]')?.textContent).toContain(
    "Reconnect Slack in Connectors in the sidebar.",
  );
  page.getByText("Checked 2 hours ago. Found 3 things for you.");
  page.getByText(/^Tomorrow at /);
  // How often it looks, as the page's Schedule section picks it (its Select's own words).
  page.getByText("Every 4 hours");
  page.getByText("Your version 3");
  // A Bot switched off says so; one that reaches the person directly says that. Each in its
  // Settings row's words, and never the Bot's own Proactivity beside it (dogfooding, Dec 2026).
  const finance = status.querySelector('[data-own="finance"]');
  expect(finance?.textContent).toContain(
    "Your Chief of Staff doesn't hear from it",
  );
  const recruiting = status.querySelector('[data-own="recruiting"]');
  expect(recruiting?.textContent).toContain("Reaches you directly");
  expect(status.querySelectorAll("[data-own] [data-looking]")).toHaveLength(0);
  expect(linksIn(status)).toEqual([
    ["Open Chief of Staff", "/settings/chief-of-staff"],
    ["Open its conversation", "/channel/conv_cos"],
  ]);

  // What it closed: each item's Bot, and Raised or Held back.
  const rows = [...closed.querySelectorAll("[data-own]")].map((row) => [
    row.getAttribute("data-own"),
    row.textContent?.includes("Raised") ? "Raised" : "Held back",
  ]);
  expect(rows).toEqual([
    ["item_renewal", "Raised"],
    ["item_pipeline", "Held back"],
    ["item_invoices", "Held back"],
  ]);

  // Its instructions: the whole text, and each version saved.
  expect(
    instructions.querySelector("[data-slot=instructions-text]")?.textContent,
  ).toContain("Hold back anything a Bot can finish without them.");
  expect(
    [...instructions.querySelectorAll("[data-own]")].map((row) =>
      row.getAttribute("data-own"),
    ),
  ).toEqual(["version-3", "version-2", "version-1"]);
});

test("a change waits on the person with the lines that change, and each says what came of it", async () => {
  const view = draw("changes");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  // Asked in the person's words, with why it asks every time.
  within(waiting).getByText(
    "Change what matters to you in your checks across Bots",
  );
  within(waiting).getByText(
    "This changes what your Chief of Staff does on its own each morning, so it asks you every time.",
  );
  // The lines that change, never the whole text twice.
  const diff = waiting.querySelector("[data-slot=instructions-diff]");
  const added = [...(diff?.querySelectorAll('[data-line="new"]') ?? [])].map(
    (line) => line.textContent,
  );
  expect(added.join(" ")).toContain(
    "Keep back newsletters and anything from noreply addresses.",
  );
  expect(diff?.querySelectorAll('[data-line="gone"]').length).toBe(1);

  const [setUp, coverage, saved, refused] = cardsOf(view.container);
  if (!setUp || !coverage || !saved || !refused)
    throw new Error("missing a card");
  // Set up: who it hears from, by route, and its conversation to open.
  expect(setUp.getAttribute("data-state")).toBe("done");
  within(setUp).getByText("Set up your Chief of Staff");
  within(setUp).getByText("Set up");
  expect(
    [...setUp.querySelectorAll("[data-setting]")].map((row) =>
      row.getAttribute("data-setting"),
    ),
  ).toEqual([
    "Chief of Staff",
    "Reports to your Chief of Staff",
    "Reaches you directly",
    "Doesn't hear from",
  ]);
  expect(linksIn(setUp)).toContainEqual([
    "Open its conversation",
    "/channel/conv_cos",
  ]);
  // Coverage: each Bot's before and after, in its row's words.
  const support = coverage.querySelector('[data-setting="Support"]');
  expect(support?.textContent).toContain("Reports to your Chief of Staff");
  expect(support?.textContent).toContain("Reaches you directly");
  // Saved instructions: the same lines, and the Instructions screen to open.
  within(saved).getByText("Saved");
  expect(saved.querySelector("[data-slot=instructions-diff]")).not.toBeNull();
  expect(linksIn(saved)).toEqual([
    ["Open Instructions", "/settings/chief-of-staff/instructions"],
  ]);
  // Refused: the server's own words, and nothing changed.
  expect(refused.getAttribute("data-state")).toBe("refused");
  within(refused).getByText(
    /only happens when you ask for it in a conversation/,
  );

  // The apps it reads, which Bot it is, pause and start again: each its own title and done word.
  const [apps, chosen, paused, resumed] = cardsOf(view.container).slice(4);
  if (!apps || !chosen || !paused || !resumed)
    throw new Error("missing a card");
  for (const [card, title, done] of [
    [apps, "Change which connectors your Chief of Staff reads", "Changed"],
    [chosen, "Choose which Bot is your Chief of Staff", "Changed"],
    [paused, "Pause your Chief of Staff", "Paused"],
    [resumed, "Start your Chief of Staff again", "Started again"],
  ] as const) {
    expect(card.getAttribute("data-state")).toBe("done");
    // The header: what it did, then the done word on its badge.
    const header = card.querySelector("figcaption");
    expect(header?.querySelector("p")?.textContent).toBe(title);
    expect(header?.textContent).toContain(`${title}${done}`);
  }
  const slack = apps.querySelector('[data-setting="Slack"]');
  expect(slack?.textContent).toContain("Reads it");
  expect(slack?.textContent).toContain("Doesn't read it");
  expect(linksIn(paused)).toEqual([
    ["Open Chief of Staff", "/settings/chief-of-staff"],
    ["Open its conversation", "/channel/conv_cos"],
  ]);
});

test("a long text's change shows the lines that change, with the rest counted", () => {
  const same = Array.from({ length: 10 }, (_, index) => `Line ${index + 1}.`);
  const before = same.join("\n");
  const after = [...same.slice(0, 5), "A new line.", ...same.slice(5)].join(
    "\n",
  );
  expect(instructionsDiff(before, after)).toEqual([
    { kind: "skip", text: "3 lines the same" },
    { kind: "same", text: "Line 4." },
    { kind: "same", text: "Line 5." },
    { kind: "new", text: "A new line." },
    { kind: "same", text: "Line 6." },
    { kind: "same", text: "Line 7." },
    { kind: "skip", text: "3 lines the same" },
  ]);
});
