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
import { OUTCOME_WORDS } from "@/components/settings-tools/change-tense";
import { appForOrgResultOf } from "@/components/settings-tools/organization-tool-results";
import { settingsResult } from "@/components/settings-tools/registry";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  ORG_CALLS,
  type OrgCall,
  orgWaitingRequests,
  type Scene,
} from "./settings-tool-cards-organization.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The organization tools' cards (manage_app_for_org, manage_organization) and the admin tools' new
 * actions, drawn in the conversation by their own cards: a list read, a change waiting on the
 * person with its own before and after and who it reaches, then what came of it, from the result
 * the server wrote. The transcript draws the same thing live and from history after a reload, so
 * this is both. The same calls are drawn in a real browser, beside the screens they change, by
 * settings-tool-cards-organization-layout.test.tsx.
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
        requests: orgWaitingRequests(),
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

function messagesOf(calls: readonly OrgCall[]): Message[] {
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

/** The conversation, at an address of the app's router as every conversation is: its cards link. */
function draw(scene: Scene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(ORG_CALLS.filter((call) => call.scene === scene))}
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

/** Every card the scene drew, change cards and list cards, in the order of the conversation. */
const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(
    "[data-slot=admin-change-card], [data-settings-card]",
  ),
];

const waitingCard = async (view: ReturnType<typeof draw>) =>
  within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );

/**
 * How many times a card says the change can't be taken back. A confirmation says it once (GitHub's
 * Primer, Nielsen Norman Group); the end-to-end check (7 Dec 2026) found the delete-a-team card
 * saying it twice, once in the server's words and once in the card's own.
 */
const undoSaid = (card: HTMLElement | undefined) =>
  (card?.textContent ?? "").match(/can't be undone|can't undo/gi)?.length ?? 0;

test("the requests list reads as Apps' Requests, and an approval says who gets what, then that it's approved", async () => {
  const view = draw("app-requests");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Approve: Give Gmail to Scout")).toBeTruthy();
  expect(waiting.getByText("What it would change")).toBeTruthy();
  expect(waiting.getByText("Waiting")).toBeTruthy();
  expect(waiting.getByText("Approved")).toBeTruthy();
  expect(waiting.getByText("Gains access")).toBeTruthy();
  // The level approving starts the Bot's changes at, before anything is set.
  expect(waiting.getByText("Changes Scout makes with Gmail")).toBeTruthy();
  expect(waiting.getByText("Ask first")).toBeTruthy();

  await view.findByText("Requests");
  const [list, approved, refused] = cardsOf(view.container).map((card) =>
    within(card),
  );
  // The list: each request's ask, Urgent first where they said so, who asked, and their note.
  expect(list?.getByText("Give Gmail to Scout")).toBeTruthy();
  expect(
    list?.getByText(
      /^Urgent\. Sam Ortiz asked 2 hours ago: “Scout needs to read/,
    ),
  ).toBeTruthy();
  expect(
    list?.getByText("priya.nair@northwind.example asked 2 hours ago."),
  ).toBeTruthy();
  expect(list?.getByText("You asked: “For the dispatch board.”")).toBeTruthy();
  expect(list?.getByText("3 waiting")).toBeTruthy();
  expect(
    list?.getByRole("link", { name: "Open Admin → Connectors" }),
  ).toBeTruthy();
  // The approval made: the request it answered, then who it reaches.
  expect(approved?.getByText("Approve: Give Gmail to Scout")).toBeTruthy();
  expect(approved?.getByText("Changed")).toBeTruthy();
  expect(approved?.getByText("Ask first")).toBeTruthy();
  expect(approved?.getByText("The request")).toBeTruthy();
  expect(approved?.getByText("Northwind Freight · Connectors")).toBeTruthy();
  // A refusal says why, in the server's words.
  expect(
    refused?.getByText(
      "That request isn't waiting any more. It was answered or withdrawn.",
    ),
  ).toBeTruthy();
  expect(refused?.getByText("Not changed")).toBeTruthy();
  expect(refused?.getByText("Dismiss a request")).toBeTruthy();
});

test("an app's switches read as its Admin page does, and every Bot says every Bot gets every action", async () => {
  const view = draw("app-switches");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Give Gmail to every Bot")).toBeTruthy();
  expect(waiting.getByText(/gets every Gmail action/)).toBeTruthy();

  await view.findByText("Give Gmail to Ops");
  const [everyBot, owners, account, teams] = cardsOf(view.container).map(
    (card) => within(card),
  );
  expect(everyBot?.getByText("Every Bot")).toBeTruthy();
  expect(
    everyBot?.getByText(
      /Every Bot in Northwind Freight, Bots made later included, gets every Gmail action/,
    ),
  ).toBeTruthy();
  expect(everyBot?.getByText("Northwind Freight · Gmail")).toBeTruthy();
  expect(everyBot?.getByText("Open Gmail")).toBeTruthy();
  expect(
    owners?.getByText("Bot owners can give it to their Bots"),
  ).toBeTruthy();
  expect(owners?.getByText("Default (Off)")).toBeTruthy();
  expect(account?.getByText("Whose account")).toBeTruthy();
  expect(account?.getByText("One shared account")).toBeTruthy();
  expect(teams?.getByText("Teams")).toBeTruthy();
  expect(teams?.getByText("No team")).toBeTruthy();
  expect(teams?.getByText("Ops")).toBeTruthy();
});

test("turning an app off names who loses it: everyone, the Bots by name, and their owners", async () => {
  const view = draw("app-off");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Turn Gmail off for everyone")).toBeTruthy();
  expect(waiting.getByText("Bots that would lose its tools")).toBeTruthy();
  expect(waiting.getByText("Billing Reconciler")).toBeTruthy();
  expect(waiting.getByText("And 2 more Bots.")).toBeTruthy();
  expect(
    waiting.getByText(/^Everyone in Northwind Freight loses Gmail/),
  ).toBeTruthy();

  await view.findByText("Bots that lose its tools");
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card for the change that ran");
  const card = within(done);
  expect(card.getByText("Scout")).toBeTruthy();
  expect(
    card.getByText("Dispatch Planner for the Rotterdam and Hamburg lanes"),
  ).toBeTruthy();
  expect(card.getByText("And 2 more Bots.")).toBeTruthy();
  expect(card.getByText(/These people own those Bots/)).toBeTruthy();
  expect(card.getByText("Sam Ortiz")).toBeTruthy();
  expect(card.getAllByText("Loses access").length).toBe(3);
});

test("publishing a component shows its code, in the approval and the card it leaves; a draft saved does too", async () => {
  const view = draw("components");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Publish Weather")).toBeTruthy();
  expect(waiting.getByText("Code that goes live")).toBeTruthy();
  expect(waiting.getByRole("region", { name: "JavaScript code" })).toBeTruthy();
  expect(
    waiting.getByRole("region", { name: "HTML code" }).textContent,
  ).toContain('<div class="weather">');

  await view.findByText("Save a new component, Shipment ETA, as a draft");
  const [list, bots, published, saved] = cardsOf(view.container).map((card) =>
    within(card),
  );
  // The gallery's state for each component.
  expect(list?.getByText("UI components")).toBeTruthy();
  expect(list?.getByText("3 components, 2 published")).toBeTruthy();
  expect(list?.getByText("Draft only · 1 Bot held back")).toBeTruthy();
  expect(list?.getByText("Published · Edited since publishing")).toBeTruthy();
  expect(list?.getByText("Published · 3 Bots held back")).toBeTruthy();
  expect(bots?.getByText("Scout can display it")).toBeTruthy();
  // The code went live: shown as code, never as a value in a row.
  expect(published?.getByText("Code that goes live")).toBeTruthy();
  expect(
    published?.getByRole("region", { name: "CSS code" }).textContent,
  ).toContain(".weather { font-family");
  expect(
    published?.queryByText("HTML", { selector: "[data-slot=item-title]" }),
  ).toBeNull();
  expect(saved?.getByText("Code in the draft")).toBeTruthy();
  expect(saved?.getByRole("region", { name: "HTML code" })).toBeTruthy();
  // A draft with no JavaScript shows no empty box for it.
  expect(saved?.queryByRole("region", { name: "JavaScript code" })).toBeNull();
  expect(
    saved
      ?.getByRole("link", { name: "Open Shipment ETA" })
      .getAttribute("href"),
  ).toBe("/admin/components/custom_shipment_eta");
});

test("the organization's lists read as AI providers, Keys, Computers and Setup do", async () => {
  const view = draw("org-reads");
  await view.findByText("Setup");
  const [ai, keys, computers, setup] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(ai?.getByText("AI providers")).toBeTruthy();
  expect(ai?.getByText("Default")).toBeTruthy();
  expect(ai?.getAllByText("Ready").length).toBe(2);
  expect(ai?.getByText("Can't answer now")).toBeTruthy();
  expect(keys?.getByText("OpenAI · default")).toBeTruthy();
  expect(keys?.getByText("Model key · In use")).toBeTruthy();
  expect(keys?.getByText("App token · Revoked")).toBeTruthy();
  expect(keys?.getByText("1 in use")).toBeTruthy();
  // Admin's page for keys is Vault: the card is titled as it and opens it.
  expect(keys?.getByText("Vault")).toBeTruthy();
  expect(keys?.getByText("Open Vault")).toBeTruthy();
  expect(computers?.getByText("3 computers, 2 running")).toBeTruthy();
  expect(
    computers?.getByText("Browser running · Update available"),
  ).toBeTruthy();
  expect(computers?.getByText("No browser running")).toBeTruthy();
  // A computer whose `activity` says it's working reads as in use, as Computers says it.
  expect(computers?.getByText("In use")).toBeTruthy();
  expect(setup?.getByText("Needs setup")).toBeTruthy();
  expect(setup?.getByText("Not checked")).toBeTruthy();
  expect(setup?.getByText("Required")).toBeTruthy();
  // The screen that fixes a gap, linked as Setup links it.
  expect(
    setup
      ?.getByRole("link", { name: "Admin → Connectors" })
      .getAttribute("href"),
  ).toBe("/admin/plugins");
  expect(setup?.getByText(/1 optional feature isn't set up yet/)).toBeTruthy();
});

test("a change to the organization says once what can't be undone, and a rename carries the server's note", async () => {
  const view = draw("org-changes");
  const waiting = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(waiting.length).toBe(2);
  const [defaultAi, revoke] = waiting.map((one) => within(one));
  expect(defaultAi?.getByText("Anthropic · claude-sonnet-4-5")).toBeTruthy();
  // Said once, in who it reaches, as Slack and the phone say it.
  expect(
    revoke?.getByText(
      /stop answering until another key is added\. It can't be undone\.$/,
    ),
  ).toBeTruthy();
  expect(undoSaid(waiting[1])).toBe(1);

  await view.findByText("Stop Priya Nair's computers");
  const cards = cardsOf(view.container);
  const [renamed, revoked, reset, stopped, running] = cards.map((card) =>
    within(card),
  );
  expect(
    renamed?.getByText(/the sign-in page keeps showing the old name/),
  ).toBeTruthy();
  expect(renamed?.getByText("Open Organization settings")).toBeTruthy();
  expect(undoSaid(cards[1])).toBe(1);
  expect(revoked?.getByText("Changed")).toBeTruthy();
  expect(undoSaid(cards[2])).toBe(1);
  // What a reset takes beyond the server's words is still said, without saying it can't be undone again.
  expect(
    reset?.getByText("Every Bot on it is signed out of everything."),
  ).toBeTruthy();
  expect(reset?.getByText("Reset to a fresh start")).toBeTruthy();
  expect(stopped?.getByText("Open People")).toBeTruthy();
  // Still running: the ask, and that it's under way.
  expect(running?.getByText("Update a computer")).toBeTruthy();
  expect(running?.getByText("Changing")).toBeTruthy();
});

test("clearing a Bot's browser waits on the person with the Bot, the person and what it does, then says it's done", async () => {
  const view = draw("org-clear-browser");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Scout's browser, for Sam Ortiz")).toBeTruthy();
  expect(
    waiting.getByText(
      "Signs this Bot out of every site in its browser. Files, saved logins and conversations stay.",
    ),
  ).toBeTruthy();
  await view.findByText("Open Computers");
  const done = cardsOf(view.container).map((card) => within(card));
  expect(
    done.some((card) =>
      card.queryByText("Clear Scout's browser on Sam Ortiz's computer"),
    ),
  ).toBe(true);
});

test("the plan's invoices read as Invoices does, and canceling it says when it ends before anybody approves", async () => {
  const view = draw("org-plan");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Cancel Northwind Freight's plan")).toBeTruthy();
  expect(waiting.getByText("Ends on January 28, 2099")).toBeTruthy();
  expect(waiting.getByText(/Nothing is deleted/)).toBeTruthy();

  await view.findByText("Keep Northwind Freight's plan");
  const [invoices, canceled, kept] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(invoices?.getByText("3 invoices")).toBeTruthy();
  expect(invoices?.getByText("$1,088.75")).toBeTruthy();
  expect(invoices?.getByText("Not paid yet")).toBeTruthy();
  expect(invoices?.getByText("Paid")).toBeTruthy();
  expect(invoices?.getByText("Partial refund of $5.44")).toBeTruthy();
  for (const card of [canceled, kept]) {
    expect(card?.getByText("Changed")).toBeTruthy();
    expect(card?.getByText("Renews every month")).toBeTruthy();
    expect(card?.getByText("Open Organization settings")).toBeTruthy();
  }
});

test("people's lists read as Members and Invitations, with the search and a line when there's more", async () => {
  const view = draw("people-lists");
  const waiting = await waitingCard(view);
  expect(
    waiting.getByText("Cancel the invitation to lena.koch@northwind.example"),
  ).toBeTruthy();
  // Still waiting on the person: what will happen, never that it has.
  expect(waiting.getByText(OUTCOME_WORDS.removed.proposed)).toBeTruthy();
  expect(waiting.queryByText(OUTCOME_WORDS.removed.made)).toBeNull();

  await view.findByText("Invitations");
  const [members, invitations, canceled] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(members?.getByText("Matching “sa”")).toBeTruthy();
  expect(members?.getByText("3+ people in Northwind Freight")).toBeTruthy();
  expect(
    members?.getByText("sam.ortiz@northwind.example · Admin"),
  ).toBeTruthy();
  expect(members?.getByText(/^There are more\./)).toBeTruthy();
  expect(
    invitations?.getByText(
      /^Member · Pending · Expires .* · Sent by Dana Whitfield$/,
    ),
  ).toBeTruthy();
  expect(
    invitations?.getByText("Admin · Expired · Sent by Sam Ortiz"),
  ).toBeTruthy();
  expect(invitations?.queryByText(/^There are more\./)).toBeNull();
  // The card for a person reads without anybody's role: an invitation has none once canceled.
  expect(
    canceled?.getByText("Cancel the invitation to lena.koch@northwind.example"),
  ).toBeTruthy();
  expect(canceled?.getByText("Northwind Freight · Members")).toBeTruthy();
});

test("a team deleted names who loses its Bots and says once that it can't be undone; leaving says what you lose", async () => {
  const view = draw("teams-more");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const waiting = within(region);
  expect(waiting.getByText("Delete the team Sales EMEA")).toBeTruthy();
  expect(
    waiting.getByText(/They stay in the organization\. It can't be undone\.$/),
  ).toBeTruthy();
  expect(undoSaid(region)).toBe(1);
  expect(waiting.getAllByText("Loses access").length).toBe(3);

  await view.findByText("Leave Sales");
  const cards = cardsOf(view.container);
  const [deleted, left] = cards.map((card) => within(card));
  expect(undoSaid(cards[0])).toBe(1);
  expect(deleted?.getByText("Northwind Freight · Sales EMEA")).toBeTruthy();
  expect(deleted?.getByText("Priya Nair")).toBeTruthy();
  expect(
    left?.getByText("You lose what Sales was given, such as its Bots."),
  ).toBeTruthy();
  expect(left?.getByText("Leaves")).toBeTruthy();
  expect(left?.getByText("Northwind Freight · Sales · 4 people")).toBeTruthy();
});

test("a result replays from the text the transcript keeps, as it arrives after a reload", () => {
  const call = ORG_CALLS.find((one) => one.id === "call-turn-off-done");
  const read = settingsResult(call?.result);
  expect(read.state).toBe("done");
  // The card reads the output it was handed, and the same JSON as text.
  for (const value of [read.output, JSON.stringify(read.output)]) {
    const result = appForOrgResultOf(value);
    expect(result?.change?.summary).toBe("Turn Gmail off for everyone");
    expect(result?.bots?.names).toContain("Billing Reconciler");
    expect(result?.bots?.count).toBe(6);
  }
  // A list has no change in it, even with fields a newer server may add.
  const list = appForOrgResultOf({
    kind: "app_for_org",
    action: "requests",
    organization: "Acme",
    requests: [
      { id: "r1", asked: "Give Gmail to Scout", extra: 1 },
      { nope: true },
    ],
    screens: [
      { label: "Apps", path: "/admin/plugins" },
      { label: "Bad", path: "javascript:alert(1)" },
    ],
  });
  expect(list?.change).toBeUndefined();
  expect(list?.requests.map((one) => one.asked)).toEqual([
    "Give Gmail to Scout",
  ]);
  expect(list?.screens).toEqual([{ label: "Apps", path: "/admin/plugins" }]);
});
