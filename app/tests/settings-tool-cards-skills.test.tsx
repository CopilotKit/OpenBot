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
import { APPROVED_NOT_WRITTEN } from "@/lib/learning/display";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CALLS,
  type Call,
  ranResult,
  waitingRequests,
} from "./settings-tool-cards-skills.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A change to skills, learned skills or memory, drawn in the conversation by its own card: waiting
 * on the person with the skill, the Bots it reaches and who it reaches, then as what came of it,
 * from the result the server wrote. The transcript draws the same thing live and from history after
 * a reload, so this is both, and a card drawn twice from the same messages is the same card. The
 * same calls are drawn in a real browser, beside the screens they match, by
 * settings-tool-cards-skills-layout.test.tsx.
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

type Turn = Pick<Call, "id" | "ask" | "tool" | "args" | "result">;

function messagesOf(calls: readonly Turn[]): Message[] {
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
function draw(calls: readonly Turn[]) {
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

const scene = (name: Call["scene"]) =>
  draw(CALLS.filter((call) => call.scene === name));

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

const titleOf = (card: HTMLElement) =>
  card.querySelector("figcaption p")?.textContent ?? "";

test("a skill written for everyone waits on the person with who it reaches marked first, and the list, the gift and the refusal are drawn as Skills draws them", async () => {
  const view = scene("skills");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Write a skill for everyone")).toBeTruthy();
  expect(waiting.getByText("Refund triage")).toBeTruthy();
  expect(waiting.getByText("/refund-triage")).toBeTruthy();
  // Who it reaches is said prominently: the organization, and what that means.
  const reach = view.container.querySelector<HTMLElement>(
    "[data-reach=everyone]",
  );
  expect(reach?.textContent).toContain(
    "Everyone in Northwind Freight (14 people)",
  );
  expect(reach?.textContent).toContain(
    "Everyone in your organization can run it on every Bot an admin gives it to.",
  );
  expect(waiting.getByText("Who it would reach")).toBeTruthy();

  await view.findByText("Give Scout a skill");
  const cards = cardsOf(view.container);
  expect(cards.map((card) => [titleOf(card), card.dataset.state])).toEqual([
    ["Your skills", "done"],
    ["Give Scout a skill", "done"],
    ["Choose which Bots offer /refund-triage", "refused"],
  ]);
  const [list, given, refused] = cards.map((card) => within(card));
  // The list: each skill with its command, whose it is, and the Bots that offer it.
  expect(list?.getByText("3 skills, 1 of them yours.")).toBeTruthy();
  expect(list?.getByText("Offered by Ledger")).toBeTruthy();
  expect(list?.getByText("Offered by Scout and 8 more")).toBeTruthy();
  expect(list?.getByText("No Bot offers it yet")).toBeTruthy();
  expect(list?.getByText("Alexandria Montgomery-Fitzwilliam")).toBeTruthy();
  expect(
    list?.getByText("Weekly report").closest("a")?.getAttribute("href"),
  ).toBe("/skills/weekly-report");
  expect(
    list?.getByText("Open Skills").closest("a")?.getAttribute("href"),
  ).toBe("/skills");
  // The gift: the skill, the Bot that gains it, and the screen.
  expect(given?.getByText("Changed")).toBeTruthy();
  expect(given?.getByText("Weekly report")).toBeTruthy();
  expect(given?.getByText("/weekly-report")).toBeTruthy();
  expect(given?.getByText("Written by you")).toBeTruthy();
  expect(given?.getByText("Gained it")).toBeTruthy();
  // A Bot that only keeps it isn't news on a gift.
  expect(given?.queryByText("Kept it")).toBeNull();
  expect(given?.getByText("Only you. Scout is your Bot.")).toBeTruthy();
  expect(given?.getByText("Open Skills")).toBeTruthy();
  // The refusal, in the server's words.
  expect(refused?.getByText("Not changed")).toBeTruthy();
  expect(
    refused?.getByText(
      "Only an admin can choose which Bots offer a skill written for everyone. Ask an admin to do it in Admin, Skills.",
    ),
  ).toBeTruthy();
  expect(refused?.queryByText(/^Open /)).toBeNull();
});

test("deleting a skill says once that it can't be undone and names every Bot that loses it, before and after", async () => {
  const view = scene("delete");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const waiting = within(region);
  // Said once, by the approval card's own header; the body starts with the change in a sentence.
  expect(waiting.getByText("Delete a skill")).toBeTruthy();
  expect(waiting.getByText("Delete /weekly-report")).toBeTruthy();
  expect(
    waiting.getByText("People can't run it anymore, and no Bot offers it."),
  ).toBeTruthy();
  // That it can't be undone is said once, in the server's words Slack and the phone show too. The
  // card said it again in its own line (found in the end-to-end check, 7 Dec 2026).
  expect(
    (region.textContent ?? "").match(/can't be undone|can't undo/gi)?.length,
  ).toBe(1);
  expect(waiting.getByText("Bots that lose it")).toBeTruthy();
  for (const bot of ["Scout", "Ledger", "Atlas"])
    expect(waiting.getByText(bot)).toBeTruthy();
  expect(waiting.getAllByText("Loses it").length).toBe(3);

  await view.findByText("Deleted");
  const cards = cardsOf(view.container);
  const [deleted, teams] = cards.map((card) => within(card));
  // The title once: the server's sentence isn't drawn again under it when it only repeats it.
  expect(deleted?.getByText("Delete /weekly-report")).toBeTruthy();
  expect(
    (cards[0]?.textContent ?? "").match(/can't be undone|can't undo/gi)?.length,
  ).toBe(1);
  expect(deleted?.getByText("Bots that lost it")).toBeTruthy();
  expect(deleted?.getAllByText("Lost it").length).toBe(3);
  expect(
    teams?.getByText("Choose which teams can use /refund-triage"),
  ).toBeTruthy();
  expect(teams?.getByText("Sales EMEA")).toBeTruthy();
  expect(teams?.getByText("Gained it")).toBeTruthy();
  expect(teams?.getByText("Kept it")).toBeTruthy();
  expect(
    teams?.getByText("Open Skills").closest("a")?.getAttribute("href"),
  ).toBe("/admin/skills/refund-triage");
});

test("a person's learned skills read as Skills shows them, opening them to everyone's Bots says who it reaches, and a switch reads as its row", async () => {
  const view = scene("learning");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(
    waiting.getByText("Change who else's Bots use your skills"),
  ).toBeTruthy();
  expect(waiting.getByText("Everyone's Bots")).toBeTruthy();
  expect(
    view.container.querySelector("[data-reach=everyone]")?.textContent,
  ).toContain("Every Bot in Northwind Freight (23 Bots)");

  await view.findByText("Your learned skills");
  const [list, approved, auto] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(
    list?.getByText("1 waiting for review, 2 skills learned."),
  ).toBeTruthy();
  // A slug reads as words, cased as its own description writes them.
  expect(list?.getByText("Vendor payments house format")).toBeTruthy();
  expect(list?.getByText("New skill")).toBeTruthy();
  expect(list?.getByText("Every Bot may use it")).toBeTruthy();
  expect(list?.getByText("Asked to share")).toBeTruthy();
  expect(list?.getByText("The skills I choose")).toBeTruthy();
  expect(approved?.getByText("Approve a proposed skill")).toBeTruthy();
  expect(approved?.getByText("Approved")).toBeTruthy();
  expect(
    approved?.getByText(
      "Only your Bots. They use it from their next conversation.",
    ),
  ).toBeTruthy();
  expect(auto?.getByText("Turn on automatic approval")).toBeTruthy();
  // The setting as its row on the screen, its switch on.
  expect(auto?.getByText("Approve new skills automatically")).toBeTruthy();
  expect(
    auto
      ?.getByText("Approve new skills automatically")
      .closest("[data-subject]")
      ?.querySelector("[data-switch-look]")
      ?.getAttribute("data-switch-look"),
  ).toBe("on");
});

test("an admin's automatic learning lists what waits, publishing to every Bot is marked, and a failure says so", async () => {
  const view = scene("organization");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Share a skill with every Bot")).toBeTruthy();
  expect(waiting.getByText("Invoice follow up")).toBeTruthy();
  expect(waiting.getByText("Asked by Priya Nair")).toBeTruthy();

  await view.findByText("Published");
  const [list, published, failed] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(
    list?.getByText("2 waiting for review, 1 request to share."),
  ).toBeTruthy();
  expect(list?.getByText("Sharing requests")).toBeTruthy();
  expect(list?.getByText("Each person, for their own Bots")).toBeTruthy();
  expect(
    list
      ?.getByText("Open Automatic learning")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/admin/learning");
  expect(
    published?.getByText("Approve and publish a proposed skill"),
  ).toBeTruthy();
  expect(
    published?.getByText("Learned from Tom Becker's recordings"),
  ).toBeTruthy();
  const everyone = view.container.querySelectorAll("[data-reach=everyone]");
  // The approval's and the published card's.
  expect(everyone.length).toBe(2);
  expect(failed?.getByText("Didn't work")).toBeTruthy();
  expect(
    failed?.getByText("This didn't work. Ask your Bot to try again."),
  ).toBeTruthy();
});

/*
 * Learning learns on its own now, with no run to start or follow (api/openapi/learning.yaml
 * deprecates the runs). A Learn now a Bot ran before that is still its own card when the
 * conversation is read again, with what the server wrote and nothing about a run in progress.
 */
test("a Learn now read back from history is its card, saying nothing about a run in progress", async () => {
  const view = draw([
    {
      id: "call-old-learn-now",
      ask: "Learn now.",
      tool: "review_learned_skills",
      args: { scope: "organization", action: "learn_now" },
      result: ranResult({
        kind: "learned_skills",
        scope: "organization",
        action: "learn_now",
        subject: {
          kind: "run",
          id: null,
          title: "Learn now",
          description: null,
          person: null,
        },
        status: "started",
        screens: [{ label: "Automatic learning", path: "/admin/learning" }],
        summary: "Look for new skills in finished conversations now",
        before: { run: null },
        after: { run: "started", bot: null },
        changes: [{ label: "Learn now", before: null, after: "Started" }],
        affected: "Nobody yet: what it finds waits for review",
      }),
    },
  ]);
  await view.findByText("Started");
  const [card] = cardsOf(view.container);
  expect(card).toBeTruthy();
  expect(card?.querySelector("[data-subject=run]")).toBeTruthy();
  expect(card?.textContent).not.toMatch(/in progress/i);
});

/*
 * FOUND ON A REAL INTELLIGENCE 0.18.1 (2026-12-12): approving a skill for the organization said
 * "Published" and "Each of them uses it from its next conversation." while 0.18 writes the skill
 * later and the approval named none. The card says "Published" only once the result names the skill
 * (`publishedSkillId`), as the Automatic learning page does; a result from before the field keeps
 * reading as it did.
 */
test("an organization approval whose skill isn't written yet is never called published", async () => {
  const approval = (publishedSkillId?: string | null) => ({
    id: `call-approve-${String(publishedSkillId)}`,
    ask: "Publish carrier delay notice.",
    tool: "review_learned_skills" as const,
    args: { scope: "organization", action: "approve", id: "p-7" },
    result: ranResult({
      kind: "learned_skills",
      scope: "organization",
      action: "approve",
      subject: {
        kind: "proposal",
        id: "p-7",
        title: "carrier-delay-notice",
        description: "Writes the customer notice for a delay.",
        person: null,
      },
      status: "approved",
      ...(publishedSkillId === undefined ? {} : { publishedSkillId }),
      screens: [{ label: "Automatic learning", path: "/admin/learning" }],
      summary:
        "Publish Carrier delay notice to every Bot in Northwind Freight.",
      before: { status: "pending_review" },
      after: { status: "approved" },
      changes: [],
      affected: "Every Bot in Northwind Freight (23 Bots).",
    }),
  });
  for (const [publishedSkillId, published] of [
    [null, false],
    ["skill-1", true],
    [undefined, true],
  ] as const) {
    const view = draw([approval(publishedSkillId)]);
    const [card] = await waitFor(() => {
      const cards = cardsOf(view.container);
      expect(cards).toHaveLength(1);
      return cards;
    });
    const text = card?.textContent ?? "";
    if (published) {
      expect(text).toContain("Published");
      expect(text).toContain("uses it from its next conversation");
    } else {
      expect(text).toContain(APPROVED_NOT_WRITTEN.row);
      expect(text).not.toContain("Published");
      // No sentence about using it at all: nothing can, until the skill is published.
      expect(text).not.toContain("next conversation");
      expect(text).not.toContain("may use it");
    }
    cleanup();
  }
});

test("memory reads as the Memory page, and a change shows the fact, its old words and its switch", async () => {
  const view = scene("memory");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Change a memory")).toBeTruthy();
  expect(
    waiting.getByText("Prefers meetings before 11am, and never on Fridays."),
  ).toBeTruthy();
  expect(waiting.getByText("Prefers meetings in the morning.")).toBeTruthy();

  await view.findByText("Memory updated");
  const [list, edited, off, source] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(
    list?.getByText("41 memories, 1 waiting for your review, 1 app source."),
  ).toBeTruthy();
  expect(list?.getByText("Needs review")).toBeTruthy();
  expect(list?.getByText("And 38 more on the Memory page.")).toBeTruthy();
  expect(list?.getByText("Read by Atlas")).toBeTruthy();
  expect(
    list?.getByText("Sources you can add: Notion pages, Drive files."),
  ).toBeTruthy();
  expect(edited?.getByText("Changed")).toBeTruthy();
  expect(
    edited?.getByText("Open Memory").closest("a")?.getAttribute("href"),
  ).toBe("/memory");
  expect(off?.getByText("Memory turned off")).toBeTruthy();
  expect(off?.getByText("From Notion · Turned off")).toBeTruthy();
  expect(source?.getByText("Memory source added")).toBeTruthy();
  expect(source?.getByText("Added")).toBeTruthy();
  expect(source?.getByText("Notion project pages")).toBeTruthy();
  expect(source?.getByText("Read by Atlas")).toBeTruthy();
  expect(source?.getByText("Reading now")).toBeTruthy();
});

test("bringing memory over: the prompt with its Copy button, each memory waiting marked new or known, then what was added as Memory lists it", async () => {
  const view = scene("bring-over");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  // Every memory the answer holds, each marked, and the instructions it adds.
  const proposal = view.container.querySelector<HTMLElement>(
    "[data-bring-over=proposal]",
  );
  expect(proposal).toBeTruthy();
  expect(proposal?.querySelectorAll("[data-memory]").length).toBe(5);
  expect(proposal?.querySelectorAll("[data-instruction]").length).toBe(2);
  expect(
    waiting.getByText(
      "I'm planning the Q1 carrier review, due on 14 February.",
    ),
  ).toBeTruthy();

  await view.findByText("Memory brought over");
  const [prompt, done] = cardsOf(view.container);
  // The prompt, word for word, and the button that copies it.
  const promptCard = within(prompt as HTMLElement);
  expect(
    promptCard.getByRole("figure", { name: "The memory prompt" }).textContent,
  ).toContain("I'm moving to another assistant");
  expect(
    promptCard.getByRole("button", { name: "Copy the prompt" }),
  ).toBeTruthy();
  expect(
    promptCard
      .getByText("Open Bring memory from another assistant")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/memory/import");
  // What was added: each memory as Memory lists it, and the link to Memory.
  const added = within(done as HTMLElement);
  expect(
    done?.querySelectorAll("[data-bring-over=result] [data-memory]").length,
  ).toBe(4);
  expect(added.getByRole("status").textContent).toContain("4 new");
  expect(
    added.getByText("Open Memory").closest("a")?.getAttribute("href"),
  ).toBe("/memory");
});

test("a call still running says what it is about, and a card drawn again from history is the same card", async () => {
  const running: Turn[] = [
    {
      id: "call-running-read",
      ask: "Which skills do I have?",
      tool: "get_my_skills",
      args: {},
    },
    {
      id: "call-running-give",
      ask: "Give Scout my weekly report.",
      tool: "manage_skills",
      args: { action: "give_to_bot", skill: "weekly-report", botId: "Scout" },
    },
  ];
  const live = draw(running);
  await live.findByText("Reading…");
  const cards = cardsOf(live.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "running",
    "running",
  ]);
  expect(
    within(cards[1] as HTMLElement).getByText("/weekly-report"),
  ).toBeTruthy();
  expect(within(cards[1] as HTMLElement).getByText("Changing")).toBeTruthy();
  cleanup();
  queryClient.clear();

  // Drawn as the call finished, then drawn again from history, as a reload does: the same card.
  // Within the turns a transcript draws at once; older ones wait for a scroll up.
  const finished = CALLS.filter(
    (call) =>
      call.state === "done" &&
      ["delete", "learning", "memory"].includes(call.scene),
  );
  // The same markup, but for the ids React makes up for each drawing.
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(finished);
  await first.findByText("Memory updated");
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(finished);
  await again.findByText("Memory updated");
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(finished.length);
});

test("a result this app can't read is drawn from what was asked, never as raw text", async () => {
  const view = draw([
    {
      id: "call-odd",
      ask: "Give Scout the weekly report.",
      tool: "manage_skills",
      args: { action: "give_to_bot", skill: "weekly-report", botId: "Scout" },
      result: ranResult({ kind: "skills", action: "give_to_bot", odd: [1] }),
    },
  ]);
  await view.findByText("/weekly-report");
  const [card] = cardsOf(view.container);
  expect(card?.dataset.state).toBe("done");
  expect(card?.textContent).not.toContain("odd");
  expect(card?.textContent).not.toContain("{");
});
