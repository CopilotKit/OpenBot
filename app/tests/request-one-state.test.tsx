import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { type ReactNode, useState } from "react";
import { ActionDetails } from "@/components/approvals/action-details";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { ChoiceCard } from "@/components/gallery/decisions";
import { InboxRow } from "@/components/inbox/row";
import { FollowUpNotes } from "@/components/tasks/hand-notes";
import type {
  BotRequest,
  BotRequestReceipt,
  TaskListEntry,
} from "@/lib/api/generated/model";
import { ToolPlaceContext } from "@/lib/copilot/tool-place";
import { deploymentKeys } from "@/lib/deployment/queries";
import { inboxKeys, useInbox } from "@/lib/inbox/queries";
import { applyHint } from "@/lib/live/apply-hints";
import { currentOrganizationId } from "@/lib/organizations/current";
import { useWorkDockValue, WorkDockProvider } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * ONE REQUEST, ONE STATE, DRAWN ONCE, IN ONE SET OF WORDS.
 *
 * A question a Bot asks with a card is one request the server keeps, joined to the card by its tool
 * call. Mike's design: a request is "a single focusable card in the dock, with the same decision
 * represented in eligible source views and Inbox"; "No second approval card should be discoverable by
 * scrolling up"; "Questions go through the dock" (HANDOFF.md, and `drawn-once.ts`).
 *
 * FOUND ON STAGING 347 (1 Jan 2027, a real model): the question showed twice, as the card in the chat and
 * in the dock; once it closed, the card said "Not answered" while the dock said "Answered · Outcome
 * unknown". A follow-up's note read "Waits for your answer to: Waiting for your answer: …".
 *
 * Real: the dock, the card the gallery draws for `askChoice`, the transcript's place for it, Inbox's reads
 * and rows, the follow-up's note, the generated client, the query cache and the hint that reads requests
 * again. The server is faked at the HTTP boundary, answering as the API says it does.
 */
const ORG = "*/api/v2/organizations/:organizationId";
const BOT = "ledger";
const HERE = "conv-here";
const ME = "sam";
const QUESTION = "Which region should the sales summary cover?";
const ARGS = {
  title: QUESTION,
  options: [
    { id: "americas", label: "Americas" },
    { id: "emea", label: "EMEA" },
    { id: "apac", label: "APAC" },
  ],
};

let open: BotRequest[] = [];
let closed: BotRequest[] = [];
let entries: TaskListEntry[] = [];
const sentByCard: unknown[] = [];

const server = setupServer(
  http.get(`${ORG}/people/me/requests`, ({ request }) => {
    const state = new URL(request.url).searchParams.get("state");
    return HttpResponse.json({
      requests: state === "closed" ? closed : open,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }),
  http.get(`${ORG}/people/me/task-list`, () =>
    HttpResponse.json({
      entries,
      counts: { needsYou: 0, beingHandled: 0, done: entries.length, now: 0 },
      unavailable: [],
      day: null,
      nextCursor: null,
    }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  /*
   * happy-dom runs no animation, so a word leaving a card never goes: the card's badge swaps its word
   * in place, and the word it had from its own call ("Not answered") would stay beside the receipt's.
   */
  MotionGlobalConfig.skipAnimations = true;
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  open = [];
  closed = [];
  entries = [];
  sentByCard.length = 0;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** A question a Bot asked with a card, as the server lists it: answered in its conversation. */
function question(id: string, call: string): BotRequest {
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: ME,
    canAnswer: true,
    answeredIn: "conversation",
    subject: QUESTION,
    message: null,
    options: [],
    raisedAt: "2027-01-01T16:56:00.000Z",
    updatedAt: "2027-01-01T16:56:00.000Z",
    expiresAt: null,
    interruptId: null,
    toolCallId: call,
    responseSchema: null,
    source: { kind: "question", id },
    job: null,
    later: null,
    receipt: null,
  };
}

function closedCopy(
  was: BotRequest,
  receipt: Partial<BotRequestReceipt>,
  state: BotRequest["state"],
): BotRequest {
  return {
    ...was,
    state,
    canAnswer: false,
    updatedAt: "2027-01-01T16:57:00.000Z",
    receipt: {
      closedAt: "2027-01-01T16:57:00.000Z",
      answeredBy: null,
      via: null,
      version: null,
      reason: null,
      outcome: "unknown",
      message: null,
      ...receipt,
    },
  };
}

function inboxEntry(id: string): TaskListEntry {
  return {
    id: `question:${id}`,
    kind: "question",
    sourceId: id,
    state: "done",
    speed: "today",
    rank: 0,
    title: `Row ${id}`,
    detail: null,
    ask: "question",
    bots: [],
    taskId: null,
    conversationId: HERE,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2027-01-01T16:56:00.000Z",
    updatedAt: "2027-01-01T16:57:00.000Z",
    doneAt: "2027-01-01T16:57:00.000Z",
    pausedRun: null,
    feedback: null,
  } as TaskListEntry;
}

function drawAt(page: () => ReactNode) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(inboxKeys.offers(organization), {
    inbox: true,
    later: true,
    restore: true,
  });
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: page,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** What a card's call came back with, set from the test: undefined while the Bot waits on it. */
const results = new Map<string, (result: string) => void>();

/** The card the gallery draws for a call to askChoice, where the transcript draws it. */
function AskedCard({ call }: { call: string }) {
  const [result, setResult] = useState<string>();
  results.set(call, setResult);
  return (
    <ToolPlaceContext.Provider
      value={{ toolCallId: call, latest: true, spokeAfter: false }}
    >
      {result === undefined ? (
        <ChoiceCard
          args={ARGS}
          respond={async (answer) => {
            sentByCard.push(answer);
          }}
          result={undefined}
          status="executing"
        />
      ) : (
        <ChoiceCard
          args={ARGS}
          respond={undefined}
          result={result}
          status="complete"
        />
      )}
    </ToolPlaceContext.Provider>
  );
}

/** A conversation as channel-chat.tsx draws it: its transcript reads the dock, the dock under it. */
function Conversation({ children }: { children: ReactNode }) {
  const dock = useRequestDock({
    conversationId: HERE,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  const workDock = useWorkDockValue(dock);
  return (
    <>
      <WorkDockProvider value={workDock}>{children}</WorkDockProvider>
      <div>{dock.dock}</div>
    </>
  );
}

function InboxRows() {
  const inbox = useInbox({ receipts: true });
  return (
    <>
      {(inbox.list.data?.entries ?? []).map((entry) => (
        <InboxRow
          closed={inbox.closedOf.get(entry.id)}
          entry={entry}
          expanded={false}
          key={entry.id}
          onCollapse={() => {}}
          onToggle={() => {}}
          request={inbox.requestOf.get(entry.id)}
        />
      ))}
    </>
  );
}

function cardOf(scope: HTMLElement, call: string): HTMLElement {
  const card = scope.querySelector<HTMLElement>(
    `[data-slot='decision-card'][data-tool-call-id='${call}']`,
  );
  if (!card) throw new Error(`no card for ${call}`);
  return card;
}

function badgeOf(card: HTMLElement): string {
  return card.querySelector("[data-badge]")?.textContent ?? "";
}

test("a waiting question is drawn once, in the dock; the card in the chat leads there, and the dock answers it the card's way", async () => {
  open = [question("q-region", "call-region")];
  const view = drawAt(() => (
    <Conversation>
      <AskedCard call="call-region" />
    </Conversation>
  ));
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: QUESTION });

  // The chat's card holds no second set of answers: one line that leads to the dock.
  const card = await waitFor(() => {
    const found = cardOf(view.container, "call-region");
    expect(found.getAttribute("data-state")).toBe("docked");
    return found;
  });
  expect(card.getAttribute("data-request-id")).toBe("q-region");
  expect(within(card).queryAllByRole("radio")).toHaveLength(0);
  expect(
    within(card).getByRole("button", { name: "Review request" }),
  ).toBeTruthy();
  // The answers are the dock's, once.
  const emea = await within(dock).findByRole("button", { name: "EMEA" });
  expect(within(view.container).getAllByText("EMEA")).toHaveLength(1);

  // Answered from the dock, it goes back as the card's own answer.
  await userEvent.setup({ document }).click(emea);
  await waitFor(() =>
    expect(sentByCard).toEqual([{ choice: "emea", label: "EMEA" }]),
  );
});

test("a question that ended reads the same on its card and on Inbox, however it ended", async () => {
  const answered = question("q-region", "call-region");
  const movedOn = question("q-later", "call-later");
  open = [answered, movedOn];
  entries = [inboxEntry("q-region"), inboxEntry("q-later")];
  const view = drawAt(() => (
    <>
      <Conversation>
        <AskedCard call="call-region" />
        <AskedCard call="call-later" />
      </Conversation>
      <InboxRows />
    </>
  ));
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await waitFor(() => expect(dock.getAttribute("data-count")).toBe("2"));

  /*
   * Staging 347: the person wrote "yes, but use EMEA" and pressed Send now. The server took it as the
   * answer ("Answered", by them in OpenBot, nothing known of what came of it); the call's own result
   * was not one the card can read as an answer. The second was closed when the conversation went on,
   * and its call never came back.
   */
  act(() => results.get("call-region")?.("The person sent a message instead."));
  open = [];
  closed = [
    closedCopy(
      answered,
      {
        answeredBy: ME,
        via: "app",
        version: 1,
        answer: { response: "yes, but use EMEA" },
      },
      "answered",
    ),
    closedCopy(movedOn, { reason: "moved_on" }, "withdrawn"),
  ];
  act(() => applyHint(queryClient, { changed: ["requests"] }));
  await waitFor(() =>
    expect(view.queryByRole("region", { name: "Pending requests" })).toBeNull(),
  );

  for (const [call, id, state] of [
    ["call-region", "q-region", "answered"],
    ["call-later", "q-later", "withdrawn"],
  ] as const) {
    const card = await waitFor(() => {
      const found = cardOf(view.container, call);
      expect(found.getAttribute("data-request-state")).toBe(state);
      return found;
    });
    const row = await view.findByRole("article", { name: `Row ${id}` });
    const receipt = await waitFor(() => {
      const found = row.querySelector<HTMLElement>(
        `[data-slot='request-receipt'][data-request-id='${id}']`,
      );
      if (!found) throw new Error(`no receipt on Inbox for ${id}`);
      return found;
    });
    // One state, said one way: the card's badge is what Inbox's receipt says it ended as.
    await waitFor(() =>
      expect(card.querySelectorAll("[data-badge]")).toHaveLength(1),
    );
    const said = badgeOf(card);
    expect(said.length).toBeGreaterThan(0);
    const label = receipt.getAttribute("aria-label") ?? "";
    expect(label.split(". ")[0]).toBe(said);
    // Nobody answered it: nothing is said to have come of it (never "Outcome unknown").
    if (state === "withdrawn") expect(label).toBe(said);
    expect(receipt.getAttribute("data-state")).toBe(state);
  }
  // Neither card contradicts the server: the answered one is not "not answered".
  expect(badgeOf(cardOf(view.container, "call-region"))).toBe("Answered");
  expect(cardOf(view.container, "call-region").getAttribute("data-state")).toBe(
    "answered",
  );
  expect(cardOf(view.container, "call-later").getAttribute("data-state")).toBe(
    "ended",
  );
  await act(() => settleReactWork());
});

test("a follow-up that waits on a question names the question once, from the server's own text", async () => {
  open = [question("q-region", "call-region")];
  // What the server sent on staging 347: the task's waiting line where the question belongs.
  const reached = {
    taskId: "task-1",
    channelId: "conv-task",
    title: "Regional one-line sales summary",
    delivery: "after_answer" as const,
    waitsOn: {
      kind: "question",
      id: "q-region",
      asks: `Waiting for your answer: ${QUESTION}`,
    },
    next: "It reads this once they answer.",
  };
  const view = drawAt(() => (
    <Conversation>
      <FollowUpNotes reached={reached} />
    </Conversation>
  ));
  await view.findByRole("region", { name: "Pending requests" });
  const note = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      "[data-slot='follow-up-after-answer']",
    );
    if (!found) throw new Error("no note");
    expect(
      within(found).queryByRole("button", { name: /Answer it/ }),
    ).toBeTruthy();
    return found;
  });
  // The note's lead once, then the request's own question, once.
  const text = note.textContent ?? "";
  expect(text).toContain(`Waits for your answer to: ${QUESTION}`);
  expect(text).not.toContain("Waiting for your answer");
  await act(() => settleReactWork());
});

/*
 * FOUND ON STAGING 349 (1 Jan 2027): a Gmail draft's approval showed a bare "No" under its body. Its
 * `is_html: false` is named for text, so it was taken for part of the message. What the card shows as
 * the message is words only; a flag is a labelled row; and nothing in a message's structure is drawn as
 * a bare yes, no or number. The arguments are Gmail's create-draft call as the Bot sent it there.
 */
test("an approval's message shows only words: no bare yes, no or number under it, and every flag on a labelled row", () => {
  const view = render(
    <ActionDetails
      args={{
        recipient_email: "proof-yes2@example.com",
        subject: "Proof yes2",
        body: "Hello, proof note.",
        is_html: false,
        include_signature: false,
      }}
    />,
  );
  const message = view.getByText("Hello, proof note.");
  expect(message.textContent).toBe("Hello, proof note.");
  const details = view.container.querySelector("[data-slot='action-details']");
  const rows = [...(details?.querySelectorAll("dl > div") ?? [])].map((row) => [
    row.querySelector("dt")?.textContent,
    row.querySelector("dd")?.textContent,
  ]);
  expect(rows).toContainEqual(["Is HTML", "No"]);
  expect(rows).toContainEqual(["Include signature", "No"]);
  // Nothing outside a labelled row reads as a bare value.
  const unlabelled = [...(details?.querySelectorAll("*") ?? [])].filter(
    (node) =>
      node.children.length === 0 &&
      !node.closest("dl") &&
      /^(Yes|No|true|false|null|\d+)$/.test(node.textContent?.trim() ?? ""),
  );
  expect(unlabelled).toEqual([]);
  cleanup();

  // A message sent as a structure (Slack's blocks): its words, never its flags and numbers bare.
  const blocks = render(
    <ActionDetails
      args={{
        channel: "#sales",
        blocks: [
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_list",
                indent: 0,
                border: 0,
                elements: [{ type: "text", text: "EMEA first" }],
              },
            ],
            unfurl: false,
          },
        ],
      }}
    />,
  );
  const said = blocks.container.querySelector("[data-slot='action-details']");
  expect(said?.textContent).toContain("EMEA first");
  expect(said?.textContent).not.toMatch(/EMEA first\s*(No|0)/);
  expect(said?.textContent).not.toMatch(/\n(No|0)\n?$/);
});
