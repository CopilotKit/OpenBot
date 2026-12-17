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
  CALLS,
  type Call,
  waitingRequests,
} from "./settings-tool-cards-learned.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot admin's learned/ tools in the conversation, each by its own card: an edit waits on the person
 * with each file's diff, then shows what changed; a forget waits with what the Bot stops doing, then
 * shows it forgotten; a refusal says why. The transcript draws the same thing live and from history
 * after a reload, so a card drawn twice from the same messages is the same card.
 */

const originalFetch = globalThis.fetch;
/** Whether the waiting approvals carry the server's `closed` (ask every time). */
let serverSaysClosed = true;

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
        requests: waitingRequests({ closed: serverSaysClosed }),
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
  serverSaysClosed = true;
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

const scene = (name: Call["scene"]) =>
  draw(CALLS.filter((call) => call.scene === name));

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

test("an edit of a learned skill waits with each file's diff, then shows what changed, and a refusal says why", async () => {
  const view = scene("edit");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const approval = waiting.querySelector<HTMLElement>(
    "[data-learned-approval=edit]",
  );
  expect(approval).not.toBeNull();
  if (!approval) return;
  expect(
    approval.querySelector("[data-learned-skill='Score deal risk']"),
  ).not.toBeNull();
  expect(approval.querySelector("[data-scope=global]")).not.toBeNull();
  // The file's text before and after, as a diff: one line out, one line in.
  const diff = within(approval).getByRole("region", {
    name: "Diff of SKILL.md",
  });
  expect(diff.textContent).toContain("above 60");
  expect(diff.textContent).toContain("above 50, as a table");

  const cards = cardsOf(view.container);
  const done = cards.find(
    (card) =>
      card.dataset.state === "done" &&
      card.querySelector("[data-learned-card=edit]"),
  );
  expect(done).toBeDefined();
  if (!done) return;
  // Only the file the edit named, never the skill's untouched code.
  const diffs = done.querySelector<HTMLElement>("[data-learned-diffs]");
  expect(diffs?.dataset.learnedDiffs).toBe("1");
  expect(
    within(done).getByRole("region", { name: "Diff of SKILL.md" }),
  ).toBeTruthy();
  expect(done.querySelector("a[href='/bots/bot-dealdesk/skills']")).not.toBe(
    null,
  );

  const refused = cards.find((card) => card.dataset.state === "refused");
  expect(refused?.textContent).toContain("SKILL.md can't be emptied");
});

test("forgetting a learned skill waits with what the Bot stops doing, then shows it forgotten", async () => {
  const view = scene("forget");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const approval = waiting.querySelector<HTMLElement>(
    "[data-learned-approval=forget]",
  );
  expect(approval).not.toBeNull();
  expect(approval?.querySelector("[data-cant-undo]")).not.toBeNull();
  expect(approval?.querySelector("[data-scope=personal]")).not.toBeNull();
  // That it can't be undone is said once, in the server's sentence, never again by the card.
  expect(
    (approval?.textContent ?? "").split("can't be undone").length - 1,
  ).toBe(1);

  const done = cardsOf(view.container).find(
    (card) =>
      card.dataset.state === "done" &&
      card.querySelector("[data-learned-card=forget]"),
  );
  expect(done).toBeDefined();
  expect(
    done?.querySelector("[data-learned-skill=Preferences]"),
  ).not.toBeNull();
});

/**
 * The answers a waiting learned-skill card offers, by role and name, from the shared approval card
 * (the learned cards draw only its body, never answers of their own).
 */
async function answersOn(name: Call["scene"]) {
  const view = scene(name);
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  await within(waiting).findAllByRole("radio");
  return {
    radios: within(waiting)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label") ?? radio.textContent),
    standing: [
      ...within(waiting).queryAllByRole("radio", {
        name: /for this conversation|always allow/i,
      }),
      ...within(waiting).queryAllByRole("button", {
        name: /for this conversation|always allow/i,
      }),
      ...within(waiting).queryAllByRole("menuitem", {
        name: /for this conversation|always allow/i,
      }),
    ],
    allowOnce: within(waiting).queryAllByRole("radio", { name: /allow once/i }),
    deny: within(waiting).queryAllByRole("radio", { name: /^deny/i }),
  };
}

test("moving a learned skill waits with the folder it leaves and the one it goes to, then shows it moved, and a name already in determined/ is refused", async () => {
  const view = scene("move");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const approval = waiting.querySelector<HTMLElement>(
    "[data-learned-approval=move]",
  );
  expect(approval).not.toBeNull();
  if (!approval) return;
  expect(
    approval.querySelector("[data-learned-skill='Score deal risk']"),
  ).not.toBeNull();
  expect(approval.querySelector("[data-scope=global]")).not.toBeNull();
  // From learned/global/ to determined/, in that order, with the arrow named between them.
  const folders = [...approval.querySelectorAll<HTMLElement>("[data-folder]")];
  expect(folders.map((folder) => folder.dataset.folder)).toEqual([
    "from",
    "to",
  ]);
  expect(folders[0]?.textContent).toContain("learned/global/Score deal risk/");
  expect(folders[1]?.textContent).toContain("determined/Score deal risk/");
  expect(
    within(approval).getByRole("img", { name: "would move to" }),
  ).toBeTruthy();

  const cards = cardsOf(view.container);
  const done = cards.find(
    (card) =>
      card.dataset.state === "done" &&
      card.querySelector("[data-learned-card=move]"),
  );
  expect(done).toBeDefined();
  if (!done) return;
  expect(done.querySelector("[data-learned-move=moved]")).not.toBeNull();
  expect(within(done).getByRole("img", { name: "moved to" })).toBeTruthy();
  expect(done.querySelector("a[href='/bots/bot-dealdesk/skills']")).not.toBe(
    null,
  );

  const refused = cards.find((card) => card.dataset.state === "refused");
  expect(refused?.textContent).toContain(
    "already has a skill called Pipeline review in determined/",
  );
});

/*
 * A refused action is never asked about. The server checks who may do it before it asks (Bot admin's
 * check-before-asking rule, 16 Dec), so a refusal comes back at once as the call's answer, with no
 * approval waiting: its card says why and offers nothing to allow.
 */
test("an edit, a forget or a move the person may not make is refused at once: no approval card, and the card says why", async () => {
  const refusals = CALLS.filter((call) => call.state === "refused");
  expect(new Set(refusals.map((call) => call.tool))).toEqual(
    new Set([
      "edit_learned_skill",
      "forget_learned_skill",
      "move_learned_skill",
    ]),
  );
  const view = draw(refusals);
  await view.findByText(/Rename one first/);
  expect(
    view.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
  expect(view.queryAllByRole("radio")).toEqual([]);
  expect(view.queryAllByRole("button", { name: /allow/i })).toEqual([]);
  const refused = cardsOf(view.container).filter(
    (card) => card.dataset.state === "refused",
  );
  expect(refused).toHaveLength(refusals.length);
  expect(refused.map((card) => card.textContent ?? "").join("\n")).toContain(
    "Ask a Bot admin of Deal Desk",
  );
});

// A forget (any scope), a move and an edit of a global skill ask every time: only Allow once and Deny.
for (const name of ["forget", "edit", "move"] as const)
  test(`a waiting ${name} of a learned skill, which asks every time, offers only Allow once and Deny`, async () => {
    const answers = await answersOn(name);
    expect(answers.radios).toHaveLength(2);
    expect(answers.allowOnce).toHaveLength(1);
    expect(answers.deny).toHaveLength(1);
    expect(answers.standing).toEqual([]);
  });

/*
 * EXPECTED TO FAIL until the shared always-ask fix lands (Bot admin slice 2). The shared approval card
 * offers standing allows unless the server's approval says `closed`, so a server that leaves it off
 * an always-ask tool shows "Allow for this conversation" and "Always allow" (seen 16 Dec). When the
 * shared card knows these tools ask every time on its own, this passes and `test.failing` goes.
 */
for (const name of ["forget", "edit", "move"] as const)
  test.failing(`a waiting ${name} of a learned skill offers only Allow once and Deny even when the approval leaves out closed`, async () => {
    serverSaysClosed = false;
    const answers = await answersOn(name);
    expect(answers.radios).toHaveLength(2);
    expect(answers.standing).toEqual([]);
  });

test("a learned-skill card drawn again from the same messages, as after a reload, is the same card", async () => {
  const first = scene("edit");
  await first.findByRole("region", { name: "Waiting for your approval" });
  const once = cardsOf(first.container).map((card) => card.outerHTML);
  cleanup();
  const again = scene("edit");
  await again.findByRole("region", { name: "Waiting for your approval" });
  const twice = cardsOf(again.container).map((card) => card.outerHTML);
  expect(twice).toEqual(once);
});
