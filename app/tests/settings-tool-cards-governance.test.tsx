import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { governanceResultOf } from "@/components/settings-tools/governance-tool-results";
import { settingsChangeOf } from "@/components/settings-tools/settings-change-card";
import {
  SettingsToolCall,
  settingsApprovalBodyFor,
} from "@/components/settings-tools/settings-tool-card";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  ADD_MINE_CHANGE,
  ALLOW_ELSEWHERE,
  CALLS,
  type Call,
  type Scene,
  TRIAL_CHANGE,
  waitingRequests,
} from "./settings-tool-cards-governance.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The governance tools' cards (`manage_approval_rules`, `manage_boundaries`, `check_what_if`,
 * `search_activity`) in the conversation: a change waiting on the person leads with which way it
 * moves protection, from its preview's `protection`, and the card it leaves says the same; a read is
 * drawn as the Admin screen it comes from. The transcript draws the same thing live and from history
 * after a reload, so this is both. The same calls are drawn in a real browser, beside the screens, by
 * settings-tool-cards-governance-layout.test.tsx.
 */

const originalFetch = globalThis.fetch;
const BOT = getGetBotResponseMock().bot;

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
      // The Bots a replayed action names: a person never reads a Bot's id.
      if (url.pathname === "/api/v2/organizations/default/bots")
        return Response.json({
          bots: [
            { ...BOT, id: "atlas", name: "Atlas" },
            { ...BOT, id: "scout", name: "Scout" },
          ],
          nextCursor: null,
        });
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

/** Inside the app's router and query client, as every conversation is: the cards link. */
function inApp(node: () => ReactNode) {
  const root = createRootRoute({ component: node });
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

/** One scene's conversation, as the transcript draws it. */
const draw = (scene: Scene) =>
  inApp(() => (
    <ChatTranscript
      busy={false}
      messages={messagesOf(CALLS.filter((call) => call.scene === scene))}
      restoring={false}
    />
  ));

const call = (id: string) => {
  const found = CALLS.find((one) => one.id === id);
  if (!found) throw new Error(`no call ${id}`);
  return found;
};

const cardOf = (view: ReturnType<typeof render>) => {
  const card = view.container.querySelector<HTMLElement>(
    "[data-slot=admin-change-card], [data-settings-card]",
  );
  if (!card) throw new Error("no card drawn");
  return card;
};

/** One call drawn on its own, as the transcript draws it, with the result it holds. */
async function drawCall(one: Call, result: string | null = one.result ?? null) {
  const view = inApp(() => (
    <SettingsToolCall
      args={JSON.stringify(one.args)}
      name={`mcp__openbot-settings__${one.tool}`}
      result={result ?? undefined}
    />
  ));
  await waitFor(() => cardOf(view));
  return view;
}

test("letting Bots send email unasked waits on a card that says it loosens protection, and the card it leaves says so too", async () => {
  const view = draw("approvals");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const asked = within(waiting);
  // Titled with what it does, in a person's words, never the tool's name.
  expect(asked.getByText("Add an approval rule")).toBeTruthy();
  expect(asked.getByText("Loosens protection")).toBeTruthy();
  expect(
    asked.getByText(
      "Bots will do this without asking anyone: Send email on Gmail, every Bot.",
    ),
  ).toBeTruthy();
  expect(
    waiting.querySelector("[data-protection]")?.getAttribute("data-protection"),
  ).toBe("loosens");
  // The loosening comes before the rows, so it is the first thing read.
  const body = waiting.querySelector("[data-governance-change]");
  expect(body?.firstElementChild?.getAttribute("data-protection")).toBe(
    "loosens",
  );
  expect(asked.getByText("Take action without asking")).toBeTruthy();
  // The summary is the change in words; its own protection sentence is said by the badge.
  expect(
    asked.getByText(
      "Add a rule for your Bots: Send email on Gmail, every Bot. Take action without asking.",
    ),
  ).toBeTruthy();

  // Once allowed, the change's card says the same.
  const done = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=admin-change-card]",
    ),
  ];
  const added = done.find((card) =>
    card.textContent?.includes("Add a rule for your Bots"),
  );
  if (!added) throw new Error("no card for the rule added");
  expect(added.dataset.state).toBe("done");
  expect(within(added).getByText("Changed")).toBeTruthy();
  expect(within(added).getByText("Loosens protection")).toBeTruthy();
  expect(within(added).getByText("Open Approvals")).toBeTruthy();
});

test("a change to settings that loosens one thing and tightens another says it can loosen protection, and why", async () => {
  const view = draw("approvals");
  await view.findByRole("region", { name: "Waiting for your approval" });
  const settings = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=admin-change-card]",
    ),
  ].find((card) => card.textContent?.includes("approval settings"));
  if (!settings) throw new Error("no card for the settings");
  const card = within(settings);
  expect(card.getByText("Can loosen protection")).toBeTruthy();
  expect(
    card.getByText(
      "Bots' requests will no longer all go to auto-review before a person sees them.",
    ),
  ).toBeTruthy();
  expect(card.getByText("Require auto-review for everyone")).toBeTruthy();
  expect(card.getByText("Ask every time")).toBeTruthy();
  // Making shared Bots ask again tightens.
  const reset = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=admin-change-card]",
    ),
  ].find((one) => one.textContent?.includes("shared Bots ask again"));
  expect(reset && within(reset).getByText("Tightens protection")).toBeTruthy();
});

test("adding a boundary waits on a card that says it tightens protection, and turning on trial mode says it loosens", async () => {
  const view = draw("boundaries");
  const waiting = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  const [add, trial] = waiting.map((region) => within(region));
  expect(add?.getByText("Add a boundary")).toBeTruthy();
  expect(add?.getByText("Tightens protection")).toBeTruthy();
  expect(
    add?.getByText(
      "Bots will be stopped from: Stops a Bot opening the payroll site.",
    ),
  ).toBeTruthy();
  expect(
    add?.getByText("“Bots should never open the payroll site.”"),
  ).toBeTruthy();
  expect(trial?.getByText("Turn on trial mode for boundaries")).toBeTruthy();
  expect(trial?.getByText("Loosens protection")).toBeTruthy();
  expect(trial?.getByText("Trial mode")).toBeTruthy();
});

test("what you allowed for a conversation reads as the lines above its composer, and turning one off tightens protection and opens that conversation", async () => {
  const view = draw("allows");
  // Waiting: it leads with tightening, then the row it turns off.
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(
    region
      .querySelector("[data-governance-change]")
      ?.firstElementChild?.getAttribute("data-protection"),
  ).toBe("tightens");
  expect(region.querySelectorAll("[data-protection=loosens]").length).toBe(0);

  const cards = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=admin-change-card], [data-settings-card]",
    ),
  ];
  expect(cards.length).toBe(3);
  const [here, everywhere, turnedOff] = cards as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  const sections = (card: HTMLElement) =>
    [...card.querySelectorAll("[data-section]")].map((section) =>
      section.getAttribute("data-section"),
    );
  const allows = (card: HTMLElement, state: "on" | "off") =>
    card.querySelectorAll(`[data-allow=${state}]`).length;
  // This conversation's: two lines, each still allowed, under the card's title with no second
  // heading saying it again. Nothing to open: the person is there.
  expect(sections(here)).toEqual(["allows"]);
  expect(allows(here, "on")).toBe(2);
  expect(here.querySelector("a")).toBeNull();
  // Every conversation's: one more, in another conversation.
  expect(sections(everywhere)).toEqual(["allows"]);
  expect(allows(everywhere, "on")).toBe(3);
  // Turned off: tightens, said once as its before and after, and its conversation is one press
  // away. The conversation is named in the title and on the link, nowhere else.
  expect(turnedOff.dataset.state).toBe("done");
  expect(
    turnedOff
      .querySelector("[data-governance-change]")
      ?.firstElementChild?.getAttribute("data-protection"),
  ).toBe("tightens");
  expect(allows(turnedOff, "on") + allows(turnedOff, "off")).toBe(0);
  expect(
    (turnedOff.textContent ?? "").split(ALLOW_ELSEWHERE.conversation.title)
      .length - 1,
  ).toBe(2);
  expect(
    [...turnedOff.querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    ),
  ).toEqual([`/channel/${ALLOW_ELSEWHERE.conversation.channelId}`]);
});

test("Skip approvals asked for in words waits on one card that says what it means before anything else, and turning it off leaves a card that opens the Bot's Approvals", async () => {
  const view = draw("skip");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const asked = within(region);
  expect(asked.getByText("Turn on Skip approvals")).toBeTruthy();
  const body = region.querySelector("[data-governance-change]");
  expect(body?.firstElementChild?.getAttribute("data-protection")).toBe(
    "loosens",
  );
  expect(asked.getByText(/nothing checks them first/)).toBeTruthy();
  expect(asked.getByText(/sign-in details and security/)).toBeTruthy();
  // Allowed once, it stays on: the card can't promise to ask again next time.
  expect(asked.queryByText(/asked again next time/)).toBeNull();
  expect(asked.getByText(/stays on until you turn it off/)).toBeTruthy();
  const done = view.container.querySelector<HTMLElement>(
    "[data-slot=admin-change-card]",
  );
  if (!done) throw new Error("no card for turning it off");
  expect(done.dataset.state).toBe("done");
  expect(
    done
      .querySelector("[data-governance-change]")
      ?.firstElementChild?.getAttribute("data-protection"),
  ).toBe("tightens");
  expect(
    [...done.querySelectorAll("a")].map((link) => link.getAttribute("href")),
  ).toEqual(["/bots/scout/approvals"]);
});

test("a tool's approval body draws the badge from the preview's protection, carried through as the server sent it", async () => {
  const body = settingsApprovalBodyFor(
    "openbot-settings/manage_approval_rules",
  );
  if (!body) throw new Error("no approval body for manage_approval_rules");
  // A preview whose summary says nothing about protection: the badge comes from `protection` alone.
  const change = settingsChangeOf({
    ...ADD_MINE_CHANGE,
    summary: "Add a rule for your Bots: Send email on Gmail, every Bot.",
  });
  if (!change) throw new Error("no change read");
  const view = inApp(() => (
    <body.Body args={{ action: "add" }} change={change} tool={body.tool} />
  ));
  await view.findByText("Loosens protection");
  expect(
    view.getByText(
      "Bots will do this without asking anyone: Send email on Gmail, every Bot.",
    ),
  ).toBeTruthy();
  cleanup();
  // The same kind of preview, tightening, reads as tightening.
  const tightened = settingsChangeOf({
    ...TRIAL_CHANGE,
    summary: "Turn off trial mode for boundaries.",
    protection: {
      direction: "tightens",
      reasons: ["Boundaries will stop what they forbid again."],
    },
  });
  const boundaries = settingsApprovalBodyFor(
    "openbot-settings/manage_boundaries",
  );
  if (!tightened || !boundaries) throw new Error("no boundaries body");
  const again = inApp(() => (
    <boundaries.Body
      args={{ action: "trial_mode", mode: "enforce" }}
      change={tightened}
      tool={boundaries.tool}
    />
  ));
  await again.findByText("Tightens protection");
  expect(again.queryByText("Loosens protection")).toBeNull();
  expect(
    again.getByText("Boundaries will stop what they forbid again."),
  ).toBeTruthy();
});

test("a result read back from history after a reload draws the same card as it did live", async () => {
  for (const id of [
    "call-approvals-add-done",
    "call-boundaries-draft",
    "call-what-if",
    "call-activity-trail",
    "call-allows-remove-done",
  ]) {
    const one = call(id);
    const live = await drawCall(one);
    await live.findAllByText(/^Open /);
    const liveHtml = cardOf(live).outerHTML;
    cleanup();
    // A tool message read back from history holds the result as a JSON string.
    const reloaded = await drawCall(one, JSON.stringify(one.result));
    await reloaded.findAllByText(/^Open /);
    expect(cardOf(reloaded).outerHTML).toBe(liveHtml);
    cleanup();
    queryClient.clear();
  }
});

test("every card says where it is: under way, refused in the person's words, and broken", async () => {
  // Under way: a change says it's changing, a read that it's reading.
  const changing = await drawCall(call("call-approvals-add-done"), null);
  expect(within(cardOf(changing)).getByText("Changing")).toBeTruthy();
  expect(
    within(cardOf(changing)).getByText("Add an approval rule"),
  ).toBeTruthy();
  cleanup();
  const reading = await drawCall(call("call-what-if"), null);
  expect(within(cardOf(reading)).getByText("Reading…")).toBeTruthy();
  expect(
    within(cardOf(reading)).getByText(
      "Could Scout send email from Gmail in a routine?",
    ),
  ).toBeTruthy();
  cleanup();
  // Refused: the reason, in the server's words, and nothing said as changed.
  const refused = await drawCall(call("call-approvals-remove-refused"));
  const no = within(cardOf(refused));
  expect(no.getByText("Not changed")).toBeTruthy();
  expect(
    no.getByText(
      "That rule is your organization's. Only an admin can change it, in Admin under Approvals.",
    ),
  ).toBeTruthy();
  cleanup();
  // Broken: said plainly, with what to do.
  const failed = await drawCall(call("call-boundaries-failed"));
  const broke = within(cardOf(failed));
  expect(broke.getByText("Didn't work")).toBeTruthy();
  expect(
    broke.getByText("This didn't work. Ask your Bot to try again."),
  ).toBeTruthy();
  cleanup();
  const unread = await drawCall(
    call("call-activity-trail"),
    "Refused. Activity is shown only to you.",
  );
  expect(within(cardOf(unread)).getByText("Not read")).toBeTruthy();
  expect(
    within(cardOf(unread)).getByText("Activity is shown only to you."),
  ).toBeTruthy();
});

test("the approval rules read as the Approvals screen lists them: rules, locked ones, settings, guidance, a draft and its replay", async () => {
  const org = await drawCall(call("call-approvals-org-list"));
  await org.findByText("Organization approval rules");
  expect(org.getByText("Send email on Gmail, every Bot")).toBeTruthy();
  expect(org.getByText("Hand off to you")).toBeTruthy();
  expect(org.getByText("Require auto-review for everyone")).toBeTruthy();
  expect(org.getByText("Let members set personal rules")).toBeTruthy();
  expect(org.getByText("Commands on members' computers, at most")).toBeTruthy();
  expect(org.getByText("Paying and buying")).toBeTruthy();
  expect(org.getAllByText("Members do it themselves").length).toBe(2);
  expect(org.getByText("Ask before any deal over $100,000.")).toBeTruthy();
  expect(
    org.getByText("Open Approvals").closest("a")?.getAttribute("href"),
  ).toBe("/admin/approvals");
  cleanup();
  const mine = await drawCall(call("call-approvals-mine-list"));
  await mine.findByText("Your approval rules");
  expect(mine.getAllByText("Locked").length).toBe(1);
  cleanup();
  // Each app action set on its own, by the level the app's Tools list shows it at.
  const levels = await drawCall(call("call-approvals-tool-permissions"));
  await levels.findByText("Your tool permissions");
  expect(levels.getByText("Send email on Gmail")).toBeTruthy();
  expect(levels.getByText("Always ask")).toBeTruthy();
  expect(levels.getByText("Blocked")).toBeTruthy();
  expect(
    levels.getByRole("link", { name: "Open Connectors" }).getAttribute("href"),
  ).toBe("/connections");
  cleanup();
  const draft = await drawCall(call("call-approvals-describe"));
  await draft.findByText("3 organization rules from your words");
  expect(draft.getByText("Can loosen protection")).toBeTruthy();
  expect(draft.getByText("What these rules do")).toBeTruthy();
  expect(
    draft.getByText("Would remove 37 asks people answered, 2 of them denied."),
  ).toBeTruthy();
  expect(draft.getByText("Would add 5 asks.")).toBeTruthy();
  expect(
    draft.getByText(
      "Reading Drive without asking reaches every file a member's account can open.",
    ),
  ).toBeTruthy();
  cleanup();
  const guidance = await drawCall(call("call-approvals-check-guidance"));
  await guidance.findByText(
    "Auto-review asks a person about deals over $100,000.",
  );
});

test("a boundary drafted from words shows what it would have stopped, each action named as Activity names it", async () => {
  const draft = await drawCall(call("call-boundaries-draft"));
  await draft.findAllByText("Keep Bots off the payroll site");
  expect(draft.getByText("Tightens protection")).toBeTruthy();
  expect(
    draft.getByText(
      "It would have stopped 3 of the last 240 recorded actions.",
    ),
  ).toBeTruthy();
  expect(draft.getAllByText("Stopped").length).toBe(3);
  // The Bot by its name, never its id.
  await draft.findAllByText(/^Atlas · /);
  expect(draft.queryByText(/^atlas · /)).toBeNull();
  cleanup();
  const list = await drawCall(call("call-boundaries-list"));
  await list.findByText("Bots may never");
  expect(list.getByText("No payments")).toBeTruthy();
  expect(list.getByText("Stops Bots paying for anything.")).toBeTruthy();
  expect(list.getByText(/^Off\. A matching action is stopped/)).toBeTruthy();
  expect(
    list.getByText("Organization allowlist only · 1 rule · locked"),
  ).toBeTruthy();
  expect(list.getByText("Team: Sales EMEA")).toBeTruthy();
  expect(list.getByText("Open Boundaries")).toBeTruthy();
  expect(list.getByText("Open Computers")).toBeTruthy();
});

test("what would happen reads as the screen does: the outcome, the action, each control in order with the one that decides", async () => {
  const view = await drawCall(call("call-what-if"));
  await view.findByText("Asks first", { selector: "p" });
  expect(view.getByText("It asks first: Approvals decides.")).toBeTruthy();
  expect(view.getByText("Scout")).toBeTruthy();
  expect(view.getByText("A routine")).toBeTruthy();
  // The tool in words, without the app the chip before it names: not "Gmail send email".
  expect(view.getByText("Send email")).toBeTruthy();
  const layers = [
    ...view.container.querySelectorAll<HTMLElement>("[data-layer]"),
  ];
  expect(layers.map((layer) => layer.dataset.layer)).toEqual([
    "grant",
    "boundaries",
    "approvals",
    "safety",
  ]);
  expect(layers[2]?.dataset.decides).toBe("true");
  expect(within(layers[2] as HTMLElement).getByText("Decides")).toBeTruthy();
  expect(layers[3]?.dataset.unreached).toBe("true");
  expect(view.getByText("What the email says")).toBeTruthy();
  cleanup();
  const unclear = await drawCall(call("call-what-if-unclear"));
  await unclear.findByText(
    "OpenBot couldn't tell which Bot or action you mean. Name the Bot, how it's started and what it would do.",
  );
  expect(unclear.container.querySelector("[data-layer]")).toBeNull();
});

test("activity reads as Activity's rows, says when there's more without fetching it, and opens bug reports by their link", async () => {
  const trail = await drawCall(call("call-activity-trail"));
  await trail.findByText("Blocked");
  expect(trail.getByText("Done")).toBeTruthy();
  expect(trail.getByText("Failed")).toBeTruthy();
  expect(trail.getByText("Started by a routine")).toBeTruthy();
  expect(trail.getByText("Started by you")).toBeTruthy();
  expect(trail.getByText("Started by Sam Ortiz")).toBeTruthy();
  expect(trail.getByText("Newest 3 events")).toBeTruthy();
  expect(
    trail.getByText("There's more. Ask your Bot for the next page."),
  ).toBeTruthy();
  // The Bot asks for the next page: nothing on the card calls the server.
  expect(trail.container.querySelector("button")).toBeNull();
  cleanup();
  const bot = await drawCall(call("call-activity-bot"));
  await bot.findByText("Scout's activity");
  expect(
    [...bot.container.querySelectorAll("[data-section]")].map((section) =>
      section.getAttribute("data-section"),
    ),
  ).toEqual(["Needs you", "Working", "Scheduled", "On demand", "Done"]);
  expect(
    bot.getByText("2 in progress · 1 scheduled · 1 on demand"),
  ).toBeTruthy();
  cleanup();
  const bugs = await drawCall(call("call-activity-bugs"));
  await bugs.findByText(
    "The Bot stopped answering halfway through and the page showed a red error.",
  );
  expect(
    bugs.getByText("Report #42 · Travis Example · Dec 2, 2026 · 2 files"),
  ).toBeTruthy();
  expect(bugs.getByText("Looked at")).toBeTruthy();
  const opens = bugs.getAllByText("Open").map((link) => link.closest("a"));
  expect(opens.map((link) => link?.getAttribute("href"))).toEqual([
    "/admin/bug-reports/0b6f3c1e-7d2a-4f5b-9c8e-1a2b3c4d5e6f",
    "/admin/bug-reports/1c7a4d2f-8e3b-4a6c-9d0f-2b3c4d5e6f70",
  ]);
  // A report's files are opened on its page, never drawn here.
  expect(bugs.container.querySelector("img")).toBeNull();
});

test("a result that isn't the tool's own is never drawn as one", () => {
  expect(governanceResultOf({ kind: "people" })).toBeUndefined();
  expect(governanceResultOf("not json")).toBeUndefined();
  expect(
    governanceResultOf({ kind: "activity", action: "elsewhere" }),
  ).toBeUndefined();
  // A field this app doesn't know is ignored, a row missing its name left out.
  const read = governanceResultOf(
    JSON.stringify({
      kind: "boundaries",
      action: "list",
      rules: [
        { name: "No payments", effect: "deny", extra: 1 },
        { effect: "deny" },
      ],
      screens: [],
      future: true,
    }),
  );
  expect(read?.kind === "boundaries" ? read.rules?.length : -1).toBe(1);
});

test("an approval for a governance change says what it does in a person's words", () => {
  const asks = (tool: string, args: unknown) =>
    approvalPhrase({
      toolRef: `openbot-settings/${tool}`,
      scope: "openbot-settings",
      args,
    });
  expect(asks("manage_approval_rules", { action: "add" })).toBe(
    "add an approval rule",
  );
  expect(
    asks("manage_approval_rules", { scope: "organization", action: "add" }),
  ).toBe("add organization approval rules");
  expect(
    asks("manage_approval_rules", {
      scope: "organization",
      action: "settings",
    }),
  ).toBe("change your organization's approval settings");
  expect(asks("manage_boundaries", { action: "add" })).toBe("add a boundary");
  expect(
    asks("manage_boundaries", { action: "trial_mode", mode: "trial" }),
  ).toBe("turn on trial mode for boundaries");
  expect(asks("manage_boundaries", { action: "network_policy" })).toBe(
    "change where Bot computers can connect",
  );
  expect(
    asks("manage_approval_rules", {
      scope: "organization",
      action: "set_read_only",
      readOnly: true,
    }),
  ).toBe("make a connector read-only for everyone's Bots");
  expect(
    asks("manage_approval_rules", {
      scope: "organization",
      action: "set_read_only",
      readOnly: false,
    }),
  ).toBe("turn off read-only for a connector");
  expect(
    asks("manage_approval_rules", { action: "set_tool_permissions" }),
  ).toBe("change several action permissions for your Bots");
});

test("making a connector read-only asks once, on one card whose 26 changes start closed and open in place", async () => {
  const view = draw("read-only");
  const user = userEvent.setup({ document });
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  // One card for the whole change, never one per action.
  expect(
    view.getAllByRole("region", { name: "Waiting for your approval" }).length,
  ).toBe(1);
  expect(
    waiting.querySelector("[data-protection]")?.getAttribute("data-protection"),
  ).toBe("tightens");
  // The summary first, then one closed list of every action it changes.
  const review = within(waiting).getByRole("button", {
    name: "Review 26 changes",
  });
  expect(review.getAttribute("aria-expanded")).toBe("false");
  expect(waiting.querySelectorAll("[data-testid=before-after]").length).toBe(0);
  await user.click(review);
  expect(review.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() =>
    expect(waiting.querySelectorAll("[data-testid=before-after]").length).toBe(
      26,
    ),
  );

  // The card it leaves: made, its rows closed again behind the same press, and the connector one press away.
  const done = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=admin-change-card]",
    ),
  ].find((card) => card.dataset.state === "done");
  if (!done) throw new Error("no card for the change made");
  const left = within(done);
  // Called what the person approved, waiting and once made: never a shorter title after saving.
  const asked = "Make a connector read-only for everyone's Bots";
  expect(within(waiting).getAllByText(asked).length).toBeGreaterThan(0);
  expect(left.getAllByText(asked).length).toBeGreaterThan(0);
  expect(left.getByRole("button", { name: "Review 26 changes" })).toBeTruthy();
  expect(done.querySelectorAll("[data-testid=before-after]").length).toBe(0);
  const link = left.getByRole("link", { name: "Open Google Calendar" });
  expect(link.getAttribute("href")).toBe("/admin/plugins/googlecalendar");
});

test("a change to approval rules this app doesn't know yet still draws as a change, its many rows closed", async () => {
  const unknown: Call = {
    ...call("call-read-only-done"),
    id: "call-unknown-bulk",
    args: { scope: "organization", action: "set_something_new" },
  };
  const view = await drawCall(unknown);
  const drawn = cardOf(view);
  expect(drawn.dataset.state).toBe("done");
  expect(
    within(drawn).getByRole("button", { name: "Review 26 changes" }),
  ).toBeTruthy();
});
