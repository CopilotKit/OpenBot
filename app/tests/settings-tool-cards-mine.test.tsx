import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setSystemTime,
  test,
} from "bun:test";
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
import { ManageMyConnectionsCard } from "@/components/settings-tools/manage-my-connections-card";
import { ManageMyMembershipCard } from "@/components/settings-tools/manage-my-membership-card";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { reachingYouOf } from "@/components/settings-tools/update-my-settings-card";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  KEY_REFUSED,
  MINE_CALLS,
  type MineCall,
  mineWaitingRequests,
  UNASKED_PERSONAL_CHANGE,
  WINDOWS_SELF_SERVICE_OFF,
} from "./settings-tool-cards-mine.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The person's own things, changed by asking a Bot, drawn in the conversation by their own cards:
 * what they have connected and which organizations they are in, listed in the words of their
 * screens; a change waiting on them with what goes, then what came of it; and a refusal in the
 * server's words. The transcript draws the same thing live and from history after a reload, so this
 * is both. The same calls are drawn in a real browser, beside the screens, by
 * settings-tool-cards-mine-layout.test.tsx.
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
        requests: mineWaitingRequests(),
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

function messagesOf(calls: readonly MineCall[]): Message[] {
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

/** The conversation, as it is drawn live and from history after a reload. */
function draw(scene: MineCall["scene"]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(MINE_CALLS.filter((call) => call.scene === scene))}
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

/** Anything that reads as a secret: a key's start, a token, a password. */
const SECRET = /(ob_|sk-|api[_-]?key=|password|token)/i;

/*
 * The calls' dates are fixed (settings-tool-cards-mine.calls.ts), and the card says a browser's last
 * use as a relative time. On the wall clock that read "2 days ago" when this was written and "last
 * week" on 2026-12-10, which no "... ago" line matches. The clock is pinned near the calls' dates,
 * as the voice-call test pins its own (#3427).
 */
const CALLS_NOW = new Date("2026-12-06T12:00:00.000Z");

test("what you've connected is listed as your screens list it, by labels only", async () => {
  setSystemTime(CALLS_NOW);
  try {
    await connectionsListed();
  } finally {
    setSystemTime();
  }
});

async function connectionsListed() {
  const view = draw("connections");
  await view.findByText("Your connections");
  const [list] = cardsOf(view.container);
  if (!list) throw new Error("no card for the list");
  const card = within(list);
  // One section per screen, in the screens' own names.
  expect(
    [...list.querySelectorAll("[data-section]")].map(
      (section) => (section as HTMLElement).dataset.section,
    ),
  ).toEqual([
    "Connectors",
    "Your AI",
    "API keys",
    "Saved logins",
    "Connected browsers",
    "Folders on this computer",
  ]);
  expect(card.getByText("Gmail")).toBeTruthy();
  expect(
    card.getByText(/^Reconnect .+ in Connectors in the sidebar\.$/),
  ).toBeTruthy();
  // The apps added for Dana that she hasn't connected, as Apps lists them: Not connected, Connect.
  for (const [id, name] of [
    ["google-drive", "Google Drive"],
    ["composio-linear", "Linear"],
  ] as const) {
    const row = list.querySelector<HTMLElement>(`[data-own="${id}"]`);
    if (!row) throw new Error(`no row for ${name}`);
    expect(
      within(row).getByRole("button", { name: `Connect ${name}` }),
    ).toBeTruthy();
  }
  expect(card.getByText("Anthropic")).toBeTruthy();
  expect(card.getByText("Nightly report")).toBeTruthy();
  expect(card.getByText(/Never used/)).toBeTruthy();
  expect(
    card.getByText("carrier-portal.northwind-freight.example"),
  ).toBeTruthy();
  // A browser in Computer's Connected browsers' words: when, from where, and its last use.
  expect(
    card.getByText(/^Connected .+ from OpenBot, last used .+ ago$/),
  ).toBeTruthy();
  expect(card.getByText("Invoices 2026")).toBeTruthy();
  expect(card.getByText("Scout · Read-only")).toBeTruthy();
  expect(
    card.getByRole("link", { name: "Open Connectors" }).getAttribute("href"),
  ).toBe("/connections");
  // Labels only: nothing on the card reads as a key, a token or a password.
  expect(list.textContent ?? "").not.toMatch(SECRET);
}

test("revoking an API key waits on you with what stops, then says it was revoked", async () => {
  const view = draw("connections");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Revoke an API key")).toBeTruthy();
  expect(waiting.getByText('API key "Nightly report"')).toBeTruthy();
  expect(waiting.getByText("Active")).toBeTruthy();
  expect(waiting.getByText("Anything that uses this key.")).toBeTruthy();
  // Asked every time: no standing answer.
  expect(
    waiting.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  const [, revoked, disconnected, refused] = cardsOf(view.container).map(
    (card) => within(card),
  );
  expect(revoked?.getByText("Revoke an API key")).toBeTruthy();
  // The badge says it was revoked, as the row's after does.
  expect(revoked?.getAllByText("Revoked").length).toBe(2);
  expect(revoked?.getByText("Open API keys")).toBeTruthy();
  expect(disconnected?.getByText("Disconnect Gmail")).toBeTruthy();
  expect(disconnected?.getByText("Disconnected")).toBeTruthy();
  expect(disconnected?.getByText("Google Calendar")).toBeTruthy();
  expect(disconnected?.getByText("Open Gmail")).toBeTruthy();
  // Refused in a routine: said in the server's words, nothing changed, no screen to open.
  expect(refused?.getByText("Reset a Bot's browser")).toBeTruthy();
  expect(refused?.getByText("Not changed")).toBeTruthy();
  expect(
    refused?.getByText(
      "This cuts off something of yours, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't done.",
    ),
  ).toBeTruthy();
  expect(refused?.queryByText(/^Open /)).toBeNull();
});

test("a Bot's signed-in sites read as its Computer page's Signed in list, and signing out of one waits on you", async () => {
  const view = draw("browser");
  await view.findByText("Where Scout is signed in");
  const [list, signedOut, refused] = cardsOf(view.container);
  if (!list || !signedOut || !refused) throw new Error("missing a card");
  // The list, under the section's own name, each site by its host and the day, as the page has it.
  expect(
    [...list.querySelectorAll("[data-section]")].map(
      (section) => (section as HTMLElement).dataset.section,
    ),
  ).toEqual(["Signed in"]);
  expect(
    [...list.querySelectorAll("[data-own]")].map(
      (row) => (row as HTMLElement).dataset.own,
    ),
  ).toEqual([
    "https://github.com",
    "https://carrier-portal.northwind-freight.example",
    "https://admin.quarterly-reconciliation.northwind-freight.example",
  ]);
  const listed = within(list);
  expect(listed.getByText("github.com")).toBeTruthy();
  // A day from another year carries its year, as the page writes it.
  expect(listed.getByText(/^Signed in .*2025$/)).toBeTruthy();
  expect(
    listed.getByText("Open Computer").closest("a")?.getAttribute("href"),
  ).toBe("/bots/bot-scout/computer");

  // Waiting: what goes, named for the Bot, asked every time.
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Sign Scout out of a site")).toBeTruthy();
  expect(waiting.getByText("Scout's browser: github.com")).toBeTruthy();
  expect(waiting.getByText("Signed in")).toBeTruthy();
  expect(
    waiting.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  // Done: titled as the page's own button, with the Bot's Computer page one press away.
  const done = within(signedOut);
  expect(done.getByText("Sign out of github.com")).toBeTruthy();
  expect(done.getAllByText("Signed out").length).toBe(2);
  expect(
    done.getByText("Open Computer").closest("a")?.getAttribute("href"),
  ).toBe("/bots/bot-scout/computer");

  // Refused in a routine: said in the server's words, nothing changed.
  expect(within(refused).getByText("Sign out of a site")).toBeTruthy();
  expect(within(refused).getByText("Not changed")).toBeTruthy();
  expect(within(refused).queryByText(/^Open /)).toBeNull();
});

test("your organizations and invitations, joining one, and a refused leave", async () => {
  const view = draw("membership");
  await view.findByText("Your organizations");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Join an organization")).toBeTruthy();
  expect(waiting.getByText("Invited as member")).toBeTruthy();

  const [list, planned, declined, joined, refused] = cardsOf(view.container);
  if (!list || !planned || !declined || !joined || !refused)
    throw new Error("missing a card");
  // The bank refused the card: said as that, not as no card at all.
  expect(within(declined).getByText("Card")).toBeTruthy();
  expect(within(declined).getByText("Declined")).toBeTruthy();
  // Asked about the plan: the card that is saved, and the billing address that isn't.
  const billing = within(planned);
  expect(billing.getByText("Card")).toBeTruthy();
  expect(billing.getByText("Saved")).toBeTruthy();
  expect(billing.getByText("Billing address")).toBeTruthy();
  expect(billing.getByText("Missing")).toBeTruthy();
  const listed = within(list);
  expect(listed.getByText("This conversation")).toBeTruthy();
  expect(listed.getByText("Owner")).toBeTruthy();
  // As Invitations says it, with when it ends.
  expect(
    listed.getByText(
      /^Sara Lindqvist invited you to join as a member\. Expires .+\.$/,
    ),
  ).toBeTruthy();
  expect(
    listed.getByText(
      "This invitation has expired. Ask Tom Becker to send a new one.",
    ),
  ).toBeTruthy();
  expect(listed.getByText("Open Invitations")).toBeTruthy();

  expect(within(joined).getByText("Join Harbor Legal")).toBeTruthy();
  expect(within(joined).getByText("Joined")).toBeTruthy();
  // The conversation stays where it is, said once.
  expect((joined.textContent ?? "").match(/stays where it is/g)?.length).toBe(
    1,
  );

  expect(within(refused).getByText("Leave this organization")).toBeTruthy();
  expect(
    within(refused).getByText(
      "You're the only owner of Northwind Freight, so you can't leave it. Make someone else an owner first.",
    ),
  ).toBeTruthy();
});

test("removing a phone and stopping a Bot reaching you read as Notifications' own rows", async () => {
  const view = draw("devices");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Change your settings")).toBeTruthy();
  expect(
    waiting.getByText("Your devices: iOS (added 3 Dec 2026)"),
  ).toBeTruthy();
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card for the change");
  const card = within(done);
  expect(card.getByText("Your notifications")).toBeTruthy();
  expect(card.getByText("Removed")).toBeTruthy();
  expect(card.getByText("Disconnected")).toBeTruthy();
  expect(card.getByText("Connected destinations: Slack (Scout)")).toBeTruthy();
  expect(card.getByText("Open Notifications")).toBeTruthy();
  // Scout's Reaching you, where Slack is connected again.
  expect(
    card.getByText("Open Reaching you").closest("a")?.getAttribute("href"),
  ).toBe("/bots/bot-scout/reach");
});

test("checking an app's key waits on you from a routine, then shows what the check found, or the app's refusal", async () => {
  const view = draw("key");
  // Asked for by a routine: it waits on the person, with the routine's reason, the key's row, and no
  // standing answer.
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const waiting = within(region);
  expect(region.querySelector('[data-setting="Ledger key"]')).toBeTruthy();
  expect(waiting.getByText(UNASKED_PERSONAL_CHANGE)).toBeTruthy();
  expect(
    waiting.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  const [checked, refused] = cardsOf(view.container);
  if (!checked || !refused) throw new Error("missing a card");
  // Done: the verdict beside the row, as the app's page says it after Re-check, with that page one
  // press away.
  expect(checked.dataset.state).toBe("done");
  expect(checked.querySelector('[data-key-check="passed"]')).toBeTruthy();
  expect(checked.querySelector('[data-setting="Ledger key"]')).toBeTruthy();
  expect(
    [...checked.querySelectorAll("a")].map((link) => link.getAttribute("href")),
  ).toEqual(["/connections/ledger"]);
  // Refused: the route's own sentence, nothing said as checked, no screen to open.
  expect(refused.dataset.state).toBe("refused");
  expect(within(refused).getByRole("status").textContent).toBe(KEY_REFUSED);
  expect(refused.querySelector("[data-key-check]")).toBeNull();
  expect(refused.querySelector("a")).toBeNull();
});

test("a key check reads back from history after a reload as it was drawn live, and says it's under way while it runs", async () => {
  const one = MINE_CALLS.find((call) => call.id === "call-check-key-done");
  if (!one?.result) throw new Error("no key check");
  const drawn = (result: string | undefined) =>
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider
          router={
            createRouter({
              history: createMemoryHistory({ initialEntries: ["/"] }),
              routeTree: createRootRoute({
                component: () => (
                  <SettingsToolCall
                    args={JSON.stringify(one.args)}
                    name={`mcp__openbot-settings__${one.tool}`}
                    result={result}
                  />
                ),
              }),
            }) as never
          }
        />
      </QueryClientProvider>,
    );
  const cardIn = async (view: ReturnType<typeof render>) => {
    await waitFor(() => {
      if (!view.container.querySelector("[data-settings-card]"))
        throw new Error("no card yet");
    });
    return view.container.querySelector<HTMLElement>(
      "[data-settings-card]",
    ) as HTMLElement;
  };
  const live = await cardIn(drawn(one.result));
  await waitFor(() => {
    if (!live.querySelector("[data-key-check]")) throw new Error("no verdict");
  });
  const liveHtml = live.outerHTML;
  cleanup();
  // A tool message read back from history holds the result as a JSON string.
  const reloaded = await cardIn(drawn(JSON.stringify(one.result)));
  await waitFor(() => {
    if (!reloaded.querySelector("[data-key-check]"))
      throw new Error("no verdict");
  });
  expect(reloaded.outerHTML).toBe(liveHtml);
  cleanup();
  // Under way: busy, and no verdict yet.
  const running = await cardIn(drawn(undefined));
  expect(running.dataset.state).toBe("running");
  expect(running.getAttribute("aria-busy")).toBe("true");
  expect(running.querySelector("[data-key-check]")).toBeNull();
});

test("an older server's answer, without the newer fields, still draws in the screens' words", async () => {
  // A browser with no connectedAt, an invitation with no expiresAt, an AI named only by its name.
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider
        router={
          createRouter({
            history: createMemoryHistory({ initialEntries: ["/"] }),
            routeTree: createRootRoute({
              component: () => (
                <>
                  <ManageMyConnectionsCard
                    args={{ action: "list" }}
                    output={{
                      action: "list",
                      summary: "You have 1 Recorder browser connected.",
                      ai: [
                        {
                          id: "ai_1",
                          provider: "Anthropic",
                          model: null,
                          isDefault: true,
                          ready: true,
                        },
                      ],
                      browsers: [
                        {
                          id: "rec_1",
                          label: "Firefox at home",
                          via: "web",
                          recording: false,
                          lastUsedAt: null,
                        },
                      ],
                      screen: { label: "Computer", path: "/settings/computer" },
                    }}
                    state="done"
                    tool="manage_my_connections"
                  />
                  <ManageMyMembershipCard
                    args={{ action: "list" }}
                    output={{
                      action: "list",
                      invitations: [
                        {
                          id: "inv_1",
                          organization: "Harbor Legal",
                          role: "member",
                          invitedBy: "Sara Lindqvist",
                          expired: false,
                        },
                      ],
                    }}
                    state="done"
                    tool="manage_my_membership"
                  />
                </>
              ),
            }),
          }) as never
        }
      />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Never used")).toBeTruthy();
  expect(view.getByText("Anthropic")).toBeTruthy();
  expect(
    view.getByText("Sara Lindqvist invited you to join as a member."),
  ).toBeTruthy();
  // A destination named by no Bot opens no Bot's page.
  expect(
    reachingYouOf(
      {
        notifications: { destinations: [{ id: "b1", label: "Slack (Scout)" }] },
      },
      { notifications: { destinations: [] } },
    ),
  ).toBeNull();
});

test("asked who can add a card, or who waits on one, the card names them as the Organization page does", async () => {
  const drawPlan = (output: Record<string, unknown>) =>
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider
          router={
            createRouter({
              history: createMemoryHistory({ initialEntries: ["/"] }),
              routeTree: createRootRoute({
                component: () => (
                  <ManageMyMembershipCard
                    args={{ action: "plan" }}
                    output={{
                      action: "plan",
                      screen: {
                        label: "Organization",
                        path: "/settings/organization",
                      },
                      ...output,
                    }}
                    state="done"
                    tool="manage_my_membership"
                  />
                ),
              }),
            }) as never
          }
        />
      </QueryClientProvider>,
    );
  // A member whose Bots can't run: the owners and admins, each address a link to write to them.
  const member = drawPlan({
    summary: "Your Bots can't run until a card is added. Ask Dana Reyes.",
    plan: {
      required: true,
      status: "none",
      admins: [
        {
          id: "dana",
          email: "dana@acme.test",
          name: "Dana Reyes",
          role: "owner",
        },
      ],
    },
  });
  await member.findByText("Dana Reyes");
  expect(
    member.getByRole("link", { name: "dana@acme.test" }).getAttribute("href"),
  ).toMatch(/^mailto:dana@acme\.test/);
  expect(member.getByText("Owner")).toBeTruthy();
  cleanup();
  // An admin: the members who wait, and how many past the ones named; no address to write to.
  const admin = drawPlan({
    summary: "3 people can't run Bots until a card is added.",
    plan: {
      required: true,
      status: "free",
      heldBack: [
        { id: "bo", email: "bo@acme.test", name: "Bo Park", role: "member" },
        { id: "cy", email: "cy@acme.test", name: null, role: "member" },
      ],
      heldBackCount: 3,
    },
  });
  await admin.findByText("Bo Park");
  expect(admin.getByText("bo@acme.test")).toBeTruthy();
  expect(admin.getByText("cy@acme.test")).toBeTruthy();
  expect(admin.getByText("And 1 more")).toBeTruthy();
  expect(admin.queryByRole("link", { name: "bo@acme.test" })).toBeNull();
  cleanup();
  // A saved card whose payment failed: the card says so, and never that nobody's Bots stop.
  const owed = drawPlan({
    summary:
      "The last payment didn't go through. Bots keep running until January 8, 2027.",
    plan: { required: true, status: "past_due", cardOnFile: true },
  });
  await owed.findByText("Payment failed");
  expect(owed.queryByText("Saved")).toBeNull();
  expect(owed.container.textContent).not.toContain("Nobody's Bots stop");
});

test("creating your Windows computer waits on you with what it creates, then says it's being created, or why not", async () => {
  const view = draw("windows");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const waiting = within(region);
  expect(waiting.getByText("Create your Windows computer")).toBeTruthy();
  expect(waiting.getByText("Your Windows computer")).toBeTruthy();
  expect(waiting.getByText("Being created")).toBeTruthy();

  const [created, refused] = cardsOf(view.container);
  if (!created || !refused) throw new Error("missing a card");
  expect(created.dataset.state).toBe("done");
  const done = within(created);
  expect(done.getByText("Create your Windows computer")).toBeTruthy();
  // The badge: it is being created, not done, since that takes a few minutes.
  expect(done.getAllByText("Being created").length).toBeGreaterThan(0);
  expect(
    done
      .getByRole("link", { name: "Open Windows computer" })
      .getAttribute("href"),
  ).toBe("/windows-computer");

  expect(refused.dataset.state).toBe("refused");
  expect(within(refused).getByText("Not created")).toBeTruthy();
  expect(within(refused).getByText(WINDOWS_SELF_SERVICE_OFF)).toBeTruthy();
  expect(within(refused).queryByRole("link")).toBeNull();
});
