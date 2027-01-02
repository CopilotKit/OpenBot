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
import { waitUntil } from "../../tests/support/wait-until";
import { approvalInboxResponse } from "./approvals-api";
import {
  CALLS,
  type Call,
  type Scene,
  waitingRequests,
} from "./settings-tool-cards-bots.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * What a Bot's page and its Sharing page do, done by asking a Bot (`manage_bot`, `share_bot`), drawn
 * in the conversation by their own cards: waiting on the person with exactly what goes and who loses
 * it, then as what came of it, from the result the server wrote. The transcript draws the same thing
 * live and from history after a reload, so this is both. The same calls are drawn in a real browser,
 * beside the Bot page's Manage section and its Sharing page, by settings-tool-cards-bots-layout.test.tsx.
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

test("pinning asks with the Pinned switch before and after, then draws the switch as the Bot page does", async () => {
  const view = draw("manage");
  // The file's first draw loads every card's code, which under load takes longer than Testing
  // Library's one second: waited for with the shared wait and its standard limit.
  const waiting = within(
    await waitUntil(
      () => view.queryByRole("region", { name: "Waiting for your approval" }),
      "the card waiting for approval",
    ),
  );
  expect(waiting.getByText("Pin Scout to your Bots list")).toBeTruthy();
  expect(
    waiting.getByText(
      "Pin Scout to the top of your Bots list. Only your list changes.",
    ),
  ).toBeTruthy();
  expect(waiting.getByText("Pinned")).toBeTruthy();
  await view.findByText("Open Ledger");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "done",
    "refused",
  ]);
  const [pinned, paused, copied, refused] = cards.map((card) => within(card));
  expect(pinned?.getByRole("switch", { name: "Pinned" })).toBeTruthy();
  expect(pinned?.getByText("Open Scout")).toBeTruthy();
  expect(
    paused?.getByText(
      "Paused. Nothing runs for you until you turn it back on.",
    ),
  ).toBeTruthy();
  expect(
    paused
      ?.getByRole("switch", { name: "Active" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(
    copied?.getByText(
      "Your copy, private to you. Its conversations and keys weren't copied.",
    ),
  ).toBeTruthy();
  expect(
    refused?.getByText(
      "An admin assigned Front desk to you. You can't hide it.",
    ),
  ).toBeTruthy();
  expect(refused?.getByText("Not changed")).toBeTruthy();
});

/*
 * A done card's switch and its line say the same, from one value. With no state in the result, the
 * switch read from the action and the line from the missing state: a pinned Bot's card drew its
 * switch on beside "Keep it at the top of your Bots list", and a paused one its switch off beside
 * "Working for you." (found auditing every switch's words, 16 Dec 2026).
 */
test("pinned, hidden or paused with no state in the result, each card's line says what its switch shows", async () => {
  const view = draw("manage-no-state");
  await view.findByText(
    "Under Hidden on your Bots list. Only your list changes.",
  );
  const [pinned, hidden, paused] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(
    pinned
      ?.getByRole("switch", { name: "Pinned" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    pinned?.getByText("At the top of your Bots list. Only your list changes."),
  ).toBeTruthy();
  expect(
    hidden
      ?.getByRole("switch", { name: "Hidden" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    paused
      ?.getByRole("switch", { name: "Active" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(
    paused?.getByText(
      "Paused. Nothing runs for you until you turn it back on.",
    ),
  ).toBeTruthy();
});

test("reset lists exactly what it deletes and delete who loses the Bot, each saying once that it can't be undone", async () => {
  const view = draw("reset");
  const regions = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(regions.length).toBe(2);
  const [reset, remove] = regions.map((region) => within(region));
  expect(reset?.getByText("Reset Scout")).toBeTruthy();
  expect(
    reset?.getByText(
      "Resetting a Bot deletes what it has with you, so it asks you every time.",
    ),
  ).toBeTruthy();
  expect(reset?.getByText("This will delete")).toBeTruthy();
  for (const label of ["Conversations", "Routines", "Goals"])
    expect(reset?.getByText(label)).toBeTruthy();
  // Said once, at the end of the server's sentence, the words Slack and the phone show. The card
  // drew its own "You can't undo this." under it as well (found in the end-to-end check, 7 Dec 2026),
  // and the reason it asks said it again (found after the copy follow-up).
  expect(reset?.getAllByText(/You can't undo this\./).length).toBe(1);
  expect(reset?.queryAllByText(/can't be undone/).length).toBe(0);
  // Asked every time: only once, or no.
  expect(
    reset?.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  expect(remove?.getByText("Delete Ledger")).toBeTruthy();
  expect(remove?.getByText("Who loses it")).toBeTruthy();
  expect(remove?.getAllByText("Loses access").length).toBe(3);
  expect(remove?.getAllByText(/You can't undo this\./).length).toBe(1);
  expect(remove?.queryAllByText(/can't be undone/).length).toBe(0);
  expect(remove?.getByText("Deleting a Bot asks you every time.")).toBeTruthy();

  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  const [wasReset, deleted, unattended] = cards.map((card) => within(card));
  expect(wasReset?.getByText("Deleted")).toBeTruthy();
  expect(
    wasReset?.getByText(
      "1 conversation is shared with other people or Bots and was kept.",
    ),
  ).toBeTruthy();
  expect(
    wasReset?.getByText("Memories you told a Bot yourself are kept."),
  ).toBeTruthy();
  expect(deleted?.getByText("Who lost it")).toBeTruthy();
  expect(deleted?.getByText("Open Bots")).toBeTruthy();
  expect(
    unattended?.getByText(
      "Resetting a Bot deletes what it has with you, so it only happens when you ask for it in a conversation. Nobody asked here, so it wasn't done.",
    ),
  ).toBeTruthy();
});

test("a hand-off is drawn as the row under Bots it can ask, and says when an admin has them off", async () => {
  const view = draw("handoff");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Let Scout hand work to another Bot")).toBeTruthy();
  expect(waiting.getByText("Bots it can ask: Research Helper")).toBeTruthy();
  const [allowed, member] = cardsOf(view.container).map((card) => within(card));
  expect(allowed?.getByText("Bots it can ask")).toBeTruthy();
  expect(
    allowed?.getByRole("switch", { name: "Let this Bot ask Research Helper" }),
  ).toBeTruthy();
  expect(
    allowed?.getByText(
      "An admin turned off handing work between Bots. This applies once it's back on.",
    ),
  ).toBeTruthy();
  expect(allowed?.getByText("Open Setup")).toBeTruthy();
  expect(
    member?.getByText(
      "Only an admin can choose which Bots hand work to another Bot.",
    ),
  ).toBeTruthy();
});

test("sharing reads as the Sharing page: who it is published to, its link, who gains and who loses it", async () => {
  const view = draw("sharing");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Publish Scout")).toBeTruthy();
  expect(waiting.getAllByText("Gains access").length).toBe(2);
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "done",
    "done",
    "refused",
  ]);
  const [read, published, assigned, unpublished, outsider] = cards.map((card) =>
    within(card),
  );
  expect(read?.getByText("To sam.ortiz@northwind.example, Sales")).toBeTruthy();
  expect(read?.getByRole("button", { name: "Copy link" })).toBeTruthy();
  expect(read?.getByText("Assigned to")).toBeTruthy();
  // A read changes nothing: its badge says how it is shared, never "Changed".
  expect(cards[0]?.querySelector("figcaption")?.textContent).toContain(
    "Published",
  );
  expect(read?.queryByText("Changed")).toBeNull();
  expect(published?.getAllByText("Gains access").length).toBe(2);
  expect(published?.getByText("Open Sharing")).toBeTruthy();
  expect(assigned?.getByText("Assigned")).toBeTruthy();
  expect(unpublished?.getByText("Not published")).toBeTruthy();
  expect(unpublished?.getByText("Who lost it")).toBeTruthy();
  expect(unpublished?.getByText("Loses access")).toBeTruthy();
  expect(
    outsider?.getByText(
      "sarah@harbor-legal.example isn't a member of this organization.",
    ),
  ).toBeTruthy();
});

test("a Bot from a template: the templates as the Templates tab lists them, and a card showing the template and the Bot it makes", async () => {
  const view = draw("templates");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Make a new Bot from the Plan My Day template"),
  ).toBeTruthy();
  // The template it starts from, the Bot it makes, and where each skill goes.
  expect(waiting.getByText("From the template")).toBeTruthy();
  expect(waiting.getByTestId("template-row-plan-my-day")).toBeTruthy();
  expect(waiting.getByText("Morning plan")).toBeTruthy();
  expect(waiting.getByText("Private")).toBeTruthy();
  expect(waiting.getByText("/week-ahead-2")).toBeTruthy();
  expect(
    waiting.getByText(
      "/week-ahead is somebody else's skill, so this one is /week-ahead-2.",
    ),
  ).toBeTruthy();
  expect(
    waiting.getByText("Already one of your skills. The new Bot shares it."),
  ).toBeTruthy();

  await view.findByText("Open Morning plan");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  const [read, made, unknown] = cards.map((card) => within(card));
  // Every template, each opening its details on the Templates tab.
  const listed = read?.getByRole("list", { name: "Templates" });
  expect(listed?.querySelectorAll("li").length).toBe(5);
  expect(
    read?.getByTestId("template-row-plan-my-day").getAttribute("href"),
  ).toBe("/bots/templates/plan-my-day");
  expect(read?.getByText("Open Templates")).toBeTruthy();
  expect(made?.getByText("Made from the Plan My Day template.")).toBeTruthy();
  expect(made?.getByText("The new Bot")).toBeTruthy();
  expect(made?.getByText("Skills it has")).toBeTruthy();
  expect(
    unknown?.getByText(/^There's no template called Tax return\./),
  ).toBeTruthy();
});

test("a bug report waits with exactly what it sends, then says where it went; refused, it says why", async () => {
  const view = draw("bugs");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  const call = CALLS.find((one) => one.id === "call-bug-waiting");
  expect(
    waiting.getByText("Send a bug report to OpenBot by CopilotKit"),
  ).toBeTruthy();
  expect(
    waiting.getByText(
      "A bug report goes outside your organization, to OpenBot by CopilotKit, so it asks you every time.",
    ),
  ).toBeTruthy();
  expect(waiting.getByText("What is sent")).toBeTruthy();
  // Word for word what the intake receives.
  expect(waiting.getByText(String(call?.args.whatHappened))).toBeTruthy();
  expect(waiting.getByText(String(call?.args.expected))).toBeTruthy();
  expect(waiting.getByText("OpenBot adds")).toBeTruthy();
  // Asked every time: only once, or no.
  expect(
    waiting.queryByRole("radio", { name: APPROVAL_CHOICES.allow_always.label }),
  ).toBeNull();

  await view.findByText("Open Report a bug");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "refused",
    "refused",
  ]);
  const [sent, routine, off] = cards.map((card) => within(card));
  expect(sent?.getByText("Sent")).toBeTruthy();
  expect(
    sent?.getByText(
      "The OpenBot team will look into it. Its reference is FOR-482.",
    ),
  ).toBeTruthy();
  expect(routine?.getByText("Not sent")).toBeTruthy();
  expect(
    routine?.getByText(/^A bug report is only sent when you ask for it/),
  ).toBeTruthy();
  expect(
    off?.getByText(/^Bug reporting is turned off for this OpenBot/),
  ).toBeTruthy();
});

test("stopping a delegated task and restoring a computer wait with what changes, then draw as Activity and Computer do", async () => {
  const view = draw("bot-page");
  const regions = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(regions.length).toBe(2);
  const [stop, restore] = regions.map((region) => within(region));
  expect(stop?.getByText("Stop Scout's delegated task")).toBeTruthy();
  expect(stop?.getByText(/^Stop "Pull last quarter's freight/)).toBeTruthy();
  expect(stop?.getByText("Status")).toBeTruthy();
  expect(
    stop?.getByText("Only yours. Tasks handed for other people keep going."),
  ).toBeTruthy();
  expect(
    restore?.getByText("Restore Scout's computer from a saved copy"),
  ).toBeTruthy();
  expect(
    restore?.getByText(
      "Restoring a computer puts every file and sign-in on it back, so it asks you every time.",
    ),
  ).toBeTruthy();
  expect(
    restore?.getByText(/OpenBot saves it as it is now first/),
  ).toBeTruthy();
  expect(restore?.getByText("Computer")).toBeTruthy();
  // Asked every time: only once, or no.
  expect(
    restore?.queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();

  await view.findByText("Open Activity");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "refused",
    "done",
    "done",
    "refused",
    "refused",
  ]);
  const [stopped, gone, copies, restoring, unattended, notYours] = cards.map(
    (card) => within(card),
  );
  expect(
    stopped?.getByText("Research Helper stopped working on it for you."),
  ).toBeTruthy();
  expect(stopped?.getByText(/^Delegated task · stopped/)).toBeTruthy();
  expect(
    gone?.getByText("That delegated task is not running or queued."),
  ).toBeTruthy();
  expect(copies?.getByText("3 saved copies of its computer.")).toBeTruthy();
  expect(copies?.getByText("Saved copies")).toBeTruthy();
  // A read's badge counts the copies; it never says "Changed".
  expect(cards[2]?.querySelector("figcaption")?.textContent).toContain(
    "3 copies",
  );
  expect(copies?.getByText("Open Computer")).toBeTruthy();
  // A restore runs on after the card: it says so, as the Computer page does.
  expect(restoring?.getByRole("status").textContent).toMatch(
    /^Restoring this computer to how it was on/,
  );
  expect(restoring?.getByLabelText("Restored from this copy")).toBeTruthy();
  expect(cards[3]?.querySelector("figcaption")?.textContent).toContain(
    "Restoring",
  );
  expect(
    unattended?.getByText(
      /^Restoring a computer puts every file and sign-in on it back, so it only happens when you ask/,
    ),
  ).toBeTruthy();
  expect(
    notYours?.getByText(
      "Only an admin, or the person whose computer it is when they own the Bot, can do this.",
    ),
  ).toBeTruthy();
});

/*
 * A Bot turning its computer on for the person, as the Computer's Turn on does: the card waits with
 * Off to Starting, then says where the computer is, as the Computer says it. Live and after a reload.
 */
test("turning a Bot's computer on waits with Off to Starting, then says where the computer is", async () => {
  const view = draw("computer");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Turn on Scout's computer")).toBeTruthy();
  // The body goes on from the title, never saying it again (shared/title-once.ts).
  expect(waiting.getByText(/^It takes about a minute/)).toBeTruthy();
  expect(waiting.getByText("Off")).toBeTruthy();
  expect(waiting.getByText("Starting")).toBeTruthy();

  await view.findAllByText("Open Computer");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  const [starting, failed, already] = cards.map((card) => within(card));
  expect(cards[0]?.querySelector("figcaption")?.textContent).toContain(
    "Starting",
  );
  expect(
    starting?.getByText("Starting. It's ready in about a minute."),
  ).toBeTruthy();
  expect(starting?.getByText("Open Computer")).toBeTruthy();
  expect(cards[1]?.querySelector("figcaption")?.textContent).toContain(
    "Couldn't start",
  );
  expect(
    failed?.getByText(
      "There's no room to start it right now. Try again in a few minutes.",
    ),
  ).toBeTruthy();
  expect(failed?.getByText("Its computer didn't turn on.")).toBeTruthy();
  expect(already?.getByText("Scout's computer is already on.")).toBeTruthy();
});

test("pausing and resuming a Bot's computer wait with what changes, then draw as Computer settings does; a shared computer is refused in the server's words", async () => {
  const view = draw("computer-pause");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Pause Scout's computer for you")).toBeTruthy();
  // The body goes on from the title, never saying it again (shared/title-once.ts).
  expect(waiting.getByText(/^Its browser closes/)).toBeTruthy();
  expect(
    waiting.getByText("Only yours. Other people's use of Scout carries on."),
  ).toBeTruthy();

  await view.findAllByText("Open Computer");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  // The answer is the computer's status, as Turn on's is: off, and paused or not.
  const [paused, resumed, shared] = cards.map((card) => within(card));
  expect(paused?.getByText("Its computer is paused for you.")).toBeTruthy();
  expect(
    paused?.getByText(/^Paused for you\. Its browser is closed/),
  ).toBeTruthy();
  expect(cards[0]?.querySelector("figcaption")?.textContent).toContain(
    "Paused",
  );
  expect(
    resumed?.getByText("Its computer is back in use for you."),
  ).toBeTruthy();
  expect(
    resumed?.getByText(/^It can use its computer for you again/),
  ).toBeTruthy();
  expect(cards[1]?.querySelector("figcaption")?.textContent).toContain(
    "Resumed",
  );
  expect(
    shared?.getByText(
      "Everyone who uses this Bot shares its computer, so one person can't pause it. An admin can stop it on the Computers page.",
    ),
  ).toBeTruthy();
});

test("an approval for either tool is titled with what it does to the Bot, by its name", () => {
  const asks = (tool: string, args: unknown, name?: string) =>
    approvalPhrase({
      toolRef: `openbot-settings/${tool}`,
      scope: "openbot-settings",
      args,
      ...(name
        ? { target: { change: { bot: { id: "b", name }, summary: "" } } }
        : {}),
    });
  expect(asks("manage_bot", { action: "delete" }, "Ledger")).toBe(
    "delete Ledger",
  );
  expect(asks("manage_bot", { action: "reset" }, "Scout")).toBe("reset Scout");
  expect(asks("manage_bot", { action: "pause" }, "Scout")).toBe(
    "pause Scout for you",
  );
  expect(asks("manage_bot", { action: "unhide" }, "Scout")).toBe(
    "put Scout back on your Bots list",
  );
  expect(asks("manage_bot", { action: "allow_handoff" }, "Scout")).toBe(
    "let Scout hand work to another Bot",
  );
  // A saved rule, or a preview with no Bot, names none.
  expect(asks("manage_bot", { action: "duplicate" })).toBe(
    "make your own copy of a Bot",
  );
  expect(asks("share_bot", { action: "publish" }, "Scout")).toBe(
    "publish Scout",
  );
  expect(asks("share_bot", { action: "unpublish" }, "Scout")).toBe(
    "stop sharing Scout",
  );
  expect(asks("share_bot", { action: "assign" }, "Scout")).toBe(
    "pin Scout on a team's Bots lists",
  );
  // A new Bot from a template, by the template its preview names; a bug report, by where it goes.
  expect(
    approvalPhrase({
      toolRef: "openbot-settings/manage_bot",
      scope: "openbot-settings",
      args: { action: "from_template" },
      target: { change: { after: { template: { name: "Plan My Day" } } } },
    }),
  ).toBe("make a new Bot from the Plan My Day template");
  expect(asks("manage_bot", { action: "from_template" })).toBe(
    "make a new Bot from a template",
  );
  expect(asks("report_a_bug", { whatHappened: "It broke." })).toBe(
    "send a bug report to OpenBot by CopilotKit",
  );
  expect(asks("manage_bot_model_gateway", { action: "turn_on" }, "Scout")).toBe(
    "let Scout use this OpenBot's models",
  );
  expect(
    asks("manage_bot_model_gateway", { action: "turn_off" }, "Scout"),
  ).toBe("stop Scout using this OpenBot's models");
});

test("letting a connected Bot use this OpenBot's models asks every time with the protection it loosens, then draws the Setup switch as it stands", async () => {
  const view = draw("model-gateway");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const waiting = within(region);
  // Loosens protection, shown before and after, and never offered as a standing answer.
  expect(region.querySelector('[data-protection="loosens"]')).not.toBeNull();
  expect(waiting.getAllByTestId("before-after").length).toBe(1);
  expect(
    waiting.queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();

  await view.findAllByText("Open Setup");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
    "done",
  ]);
  const [on, read, refused, off] = cards;
  const switchOf = (card: HTMLElement | undefined) =>
    within(card as HTMLElement).getByRole("switch", {
      name: "Use this OpenBot's models",
    });
  // Turned on: the switch reads on, protection loosened, and the card opens the Bot's Setup.
  expect(switchOf(on).getAttribute("aria-checked")).toBe("true");
  expect(on?.querySelector('[data-protection="loosens"]')).not.toBeNull();
  expect(
    within(on as HTMLElement)
      .getByRole("link", { name: /Open Setup/ })
      .getAttribute("href"),
  ).toBe("/bots/bot_scout/setup");
  // A read changes nothing and says nothing about protection.
  expect(switchOf(read).getAttribute("aria-checked")).toBe("false");
  expect(read?.querySelector("[data-protection]")).toBeNull();
  // A member is refused, and no switch is drawn as if it changed.
  expect(
    within(refused as HTMLElement).queryByRole("switch", {
      name: "Use this OpenBot's models",
    }),
  ).toBeNull();
  // Turned off again: off, and protection tightened.
  expect(switchOf(off).getAttribute("aria-checked")).toBe("false");
  expect(off?.querySelector('[data-protection="tightens"]')).not.toBeNull();
});
