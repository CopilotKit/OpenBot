import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import type { ReactNode } from "react";
import { FiledApprovals } from "@/components/approvals/filed-approvals";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ChiefOfStaffTasks } from "@/components/chief-of-staff/tasks-tab";
import { MorningBriefCard } from "@/components/tasks-list/morning-brief-card";
import type {
  MorningBrief,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { setNeedsYouOpen } from "@/lib/needs-you-panel";
import { queryClient } from "@/query-client";
import {
  approvalDecisionPath,
  approvalInboxResponse,
  approvalWriteResponse,
  questionResponsePath,
} from "./approvals-api";
import { problemResponse } from "./bots-api";
import { ORGANIZATION_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY ITEM OPENS ITS OWN PLACE, WHEREVER IT IS LISTED. Found in dogfooding (18 Dec 2026): a morning
 * brief named eight things that needed the person, and none of them could be opened: they were
 * approvals the Chief of Staff's look had asked, in a run with no conversation, so no page drew them.
 * On All tasks, a title took a link's pointer and a click went nowhere.
 *
 * One rule says where an entry opens (lib/tasks-list/place.ts), and the brief's card, the Tasks list
 * and the Needs you sheet each draw it as a link to that place, from the entry's own ids. What has no
 * place is plain words. A look's approvals are filed under the Chief of Staff's conversation, which
 * draws their cards. The server is faked at the HTTP edge with the answers api/openapi gives.
 */

const PEOPLE = `${ORGANIZATION_PATH}/people/me`;
const originalFetch = globalThis.fetch;
let list: TaskListPage | undefined;
let brief: MorningBrief | undefined;
let inbox: unknown[] = [];
let questions: unknown[] = [];
/** The writes the app sent, as `<path> <body>`, and how often it read the list. */
let writes: string[] = [];
let listReads = 0;
/** What the server says it offers; undefined is a server that answers nothing (an older one). */
let offers: Record<string, unknown> | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  MotionGlobalConfig.skipAnimations = true;
  globalThis.fetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const served = { enabled: true, requests: inbox, questions };
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      ).pathname;
      const method = (
        input instanceof Request ? input.method : (init?.method ?? "GET")
      ).toUpperCase();
      if (method !== "GET") {
        const body =
          input instanceof Request
            ? await input.clone().text()
            : String(init?.body ?? "");
        writes.push(`${path} ${body}`);
        const written = approvalWriteResponse(input, { method, body }, served);
        if (written) return written;
      }
      const fromInbox = approvalInboxResponse(input, served);
      if (fromInbox) return fromInbox;
      if (path === `${PEOPLE}/task-list` && list) {
        listReads += 1;
        return Response.json(list);
      }
      if (path.startsWith(`${PEOPLE}/morning-briefs/`) && brief)
        return Response.json(brief);
      if (path === `${ORGANIZATION_PATH}/deployment` && offers)
        return Response.json(offers);
      return problemResponse(404, "not served");
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  setNeedsYouOpen(false);
  list = undefined;
  brief = undefined;
  inbox = [];
  questions = [];
  writes = [];
  listReads = 0;
  offers = undefined;
});
afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const CHIEF = {
  id: "cos",
  name: "Chief of Staff",
  avatarSeed: null,
  role: "holder" as const,
};

function entry(given: Partial<TaskListEntry> & { id: string }): TaskListEntry {
  return {
    kind: "item",
    sourceId: given.id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "decision",
    bots: [CHIEF],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-18T07:00:00Z",
    updatedAt: "2026-12-18T07:00:00Z",
    doneAt: null,
    ...given,
  };
}

/** One of each kind of place, as the server lists them. */
const QUESTION = entry({
  id: "question:q1",
  kind: "question",
  title: "Which venue do you want?",
  ask: "question",
  conversationId: "conv_sales",
});
const TASK = entry({
  id: "task:t1",
  kind: "task",
  title: "Draft the Q1 plan",
  ask: "review",
  taskId: "t1",
  conversationId: "conv_plan",
  // Its conversation is where it is worked on, ahead of the page it came from.
  link: "https://docs.google.com/document/d/plan",
});
// The look's approval, filed under the Chief of Staff's own conversation by the server.
const LOOK_APPROVAL = entry({
  id: "approval:a1",
  kind: "approval",
  sourceId: "a1",
  title: "Send the Acme renewal",
  ask: "approval",
  speed: "now",
  conversationId: "conv_cos",
});
const FOUND = entry({
  id: "item:i1",
  // The item's own id, as the server lists it (api/openapi/tasks.yaml `sourceId`).
  sourceId: "i1",
  title: "Dana replied about the contract",
  link: "https://mail.google.com/mail/u/0/#inbox/abc",
  sourceApp: "Gmail",
});
const PAUSED = entry({
  id: "card:p1",
  kind: "card",
  title: "Paused at its step limit",
  ask: "decision",
  pausedRun: {
    id: "0123456789abcdef0123456789abcdef",
    reason: "step_limit",
    verdict: "progressing",
    steps: 40,
    summary: "Read 30 of the 50 emails.",
    host: { kind: "check-in", title: "Inbox sweep" },
  },
});
// Nowhere to open: no conversation, no page in an app, no run to answer.
const NOWHERE = entry({ id: "item:i2", title: "The office is closed Friday" });

const ENTRIES = [LOOK_APPROVAL, QUESTION, TASK, FOUND, PAUSED, NOWHERE].map(
  (one, index) => ({ ...one, rank: index + 1 }),
);

/** Where each opens, by its title: the path (and `entry`) of an in-app link, or a whole web address. */
const OPENS: Record<string, string> = {
  [LOOK_APPROVAL.title]: "/channel/conv_cos",
  [QUESTION.title]: "/channel/conv_sales",
  [TASK.title]: "/channel/conv_plan",
  [FOUND.title]: "https://mail.google.com/mail/u/0/#inbox/abc",
  [PAUSED.title]: "/chief-of-staff/tasks?entry=card:p1",
};

/** A link's place, read as OPENS says it. */
function placeOf(link: HTMLElement): string {
  const href = link.getAttribute("href") ?? "";
  if (/^https?:/.test(href)) return href;
  const url = new URL(href, "http://localhost");
  const entryId = url.searchParams.get("entry");
  return entryId ? `${url.pathname}?entry=${entryId}` : url.pathname;
}

/** One component in the app's router and query client, at `at`, as a screen draws it. */
async function draw(children: ReactNode, at = "/") {
  const rootRoute = createRootRoute({ component: () => children });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

function listing(entries: TaskListEntry[] = ENTRIES): TaskListPage {
  return {
    entries,
    counts: { needsYou: entries.length, beingHandled: 0, done: 0, now: 1 },
    nextCursor: null,
  };
}

/** Each title with a place is a link to it; the one with none is plain words, never pressable. */
function expectEachOpensItsPlace(scope: HTMLElement) {
  const where = within(scope);
  for (const [title, opens] of Object.entries(OPENS)) {
    if (title === PAUSED.title) continue;
    const link = where.getByRole("link", { name: title });
    expect(placeOf(link)).toBe(opens);
    // A page in another app opens beside OpenBot, as every link out of it does.
    if (/^https?:/.test(opens))
      expect(link.getAttribute("target")).toBe("_blank");
  }
  expect(where.getByText(NOWHERE.title)).toBeTruthy();
  expect(where.queryByRole("link", { name: NOWHERE.title })).toBeNull();
  expect(where.queryByRole("button", { name: NOWHERE.title })).toBeNull();
}

test("every item a morning brief names opens its own place, and one with none is plain words", async () => {
  list = listing();
  brief = {
    id: "brief_1",
    botId: "cos",
    conversationId: "conv_cos",
    localDate: "2026-12-18",
    summary: "Six things need you this morning.",
    counts: { needsYou: 6, beingHandled: 0, done: 0, now: 1 },
    needsYou: ENTRIES.map((one) => ({
      entryId: one.id,
      title: one.title,
      speed: one.speed,
      bots: one.bots,
      firstStep: null,
      current: one,
    })),
    beingHandled: [],
    createdAt: "2026-12-18T08:01:00Z",
  };
  const view = await draw(<MorningBriefCard briefId="brief_1" />);
  const card = (await view.findByRole("region", {
    name: "Morning brief",
  })) as HTMLElement;
  await within(card).findByText(QUESTION.title);
  expectEachOpensItsPlace(card);
  // A paused run with no conversation opens its row on the Tasks list, where it is answered.
  const paused = card.querySelector(
    `[data-entry='${PAUSED.id}']`,
  ) as HTMLElement;
  expect(
    placeOf(within(paused).getByRole("link", { name: PAUSED.title })),
  ).toBe(OPENS[PAUSED.title] as string);
  // Each row's Open goes where its words go; the row with nowhere to go offers no Open.
  const opens = Object.fromEntries(
    ENTRIES.map((one) => {
      const row = card.querySelector(`[data-entry='${one.id}']`) as HTMLElement;
      const open = within(row).queryByRole("button", { name: "Open" });
      return [one.title, open ? placeOf(open) : null];
    }),
  );
  expect(opens).toEqual({ ...OPENS, [NOWHERE.title]: null });
});

test("on All tasks each title opens its own place, a paused run opens in place, and a title with nowhere to go isn't pressable", async () => {
  list = listing();
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  await view.findByText(QUESTION.title);
  const needs = (
    view.getByRole("heading", { name: /^Needs you/ }) as HTMLElement
  ).closest("section") as HTMLElement;
  expectEachOpensItsPlace(needs);
  // A paused run is answered on its own row: its words open its card there.
  const paused = within(needs).getByRole("button", { name: PAUSED.title });
  expect(paused.getAttribute("aria-expanded")).toBe("false");
});

test("a link to a paused run's row opens All tasks with its card open", async () => {
  list = listing();
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
    "/chief-of-staff/tasks?entry=card%3Ap1",
  );
  const row = await view.findByRole("button", {
    name: `Answer: ${PAUSED.title}`,
  });
  expect(row.getAttribute("aria-expanded")).toBe("true");
});

test("in the Needs you sheet each row opens its own place, and one with nowhere to go isn't pressable", async () => {
  list = listing();
  await draw(<NeedsYouPanel />);
  act(() => setNeedsYouOpen(true));
  const sheet = await waitFor(() => {
    const found = document.querySelector("[data-needs-you-panel]");
    if (!found) throw new Error("the sheet isn't open");
    return found as HTMLElement;
  });
  await within(sheet).findByText(QUESTION.title);
  expectEachOpensItsPlace(sheet);
});

/*
 * Found in dogfooding (19 Dec 2026): Needs you read 6h, 13h, 2h, 6h, 20h, 23h down the list, because
 * each row said when it was raised while the list is ordered by when each thing last changed. Every
 * row says the time the list is ordered by.
 */
test("rows in the Needs you sheet and on All tasks say when each last changed, not when it was raised", async () => {
  const hour = 3_600_000;
  const changed = entry({
    id: "item:changed",
    title: "Check whether the collector recovered",
    raisedAt: new Date(Date.now() - 5 * 24 * hour).toISOString(),
    updatedAt: new Date(Date.now() - 2 * hour).toISOString(),
  });
  list = listing([changed]);
  await draw(<NeedsYouPanel />);
  act(() => setNeedsYouOpen(true));
  const sheet = await waitFor(() => {
    const found = document.querySelector("[data-needs-you-panel]");
    if (!found) throw new Error("the sheet isn't open");
    return found as HTMLElement;
  });
  await within(sheet).findByText(changed.title);
  expect(within(sheet).getByText(/^2\shours\sago$/)).toBeTruthy();
  expect(within(sheet).queryByText(/^5\sdays\sago$/)).toBeNull();
  act(() => setNeedsYouOpen(false));
  cleanup();

  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  await view.findByText(changed.title);
  expect(view.getByText(/^2\shours\sago$/)).toBeTruthy();
  expect(view.queryByText(/^5\sdays\sago$/)).toBeNull();
});

test("the Chief of Staff's conversation draws the cards of the approvals its look asked, and no other", async () => {
  const pending = (id: string, threadId: string, toolCallId: string) => ({
    id,
    action: {
      botId: "cos",
      toolRef: "arcade-Slack/SendMessage",
      effect: "write",
      scope: "arcade-Slack",
      threadId,
      toolCallId,
      args: { channel: "acme", text: "Renewal attached" },
      target: {},
      policy: { behaviour: "ask", source: "default", reason: "Asks first." },
    },
  });
  inbox = [
    // Asked in the look's run, filed here: drawn.
    pending("a1", "look-thread", "call-look"),
    // Asked in another conversation, filed there: not drawn here.
    pending("a2", "sales-thread", "call-sales"),
  ];
  list = listing([
    LOOK_APPROVAL,
    entry({
      id: "approval:a2",
      kind: "approval",
      sourceId: "a2",
      title: "Post in #sales",
      conversationId: "conv_sales",
    }),
  ]);
  const view = await draw(
    <FiledApprovals channelId="conv_cos" threadId="cos-thread" />,
  );
  const cards = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(cards).toHaveLength(1);
  // The card answers it: its choices are there to press.
  expect(
    within(cards[0] as HTMLElement).getAllByRole("radio").length,
  ).toBeGreaterThan(0);
});

/*
 * WHAT WAITS ON THE PERSON IS NEVER A DEAD END. Found from a person's report (21 Dec 2026): Needs you
 * listed two approvals, "commit multiple files on GitHub", with no Review, no Allow, nothing to press:
 * "there's nothing i can do about it". A Bot asked them in a run with no conversation of the person's
 * to open (the run of work handed to it by another Bot, its own thread in a group conversation, a look
 * nobody watched), so the server lists them with no conversation, and the row drew no answer at all.
 *
 * Each kind the server lists with nowhere to open is answered on its own row, with the answers every
 * other place gives it: an approval opens what it would do and Allow / Deny under the row, a question
 * opens the box to answer in, a hand-off that ran out of tries opens its Bot's Activity. Every row
 * waiting on the person has something to press, in Needs you and on All tasks.
 */
const PLAY = {
  id: "play",
  name: "Play Store Manager",
  avatarSeed: null,
  role: "holder" as const,
};
const UNPLACED_APPROVAL = entry({
  id: "approval:a9",
  kind: "approval",
  sourceId: "a9",
  title: "commit multiple files on GitHub",
  ask: "approval",
  speed: "now",
  detail: "Changing things in an app asks you first.",
  bots: [PLAY],
});
const UNPLACED_QUESTION = entry({
  id: "question:q9",
  kind: "question",
  sourceId: "q9",
  title: "Which branch should it commit to?",
  ask: "question",
  speed: "now",
  bots: [PLAY],
});
const STALLED_HANDOFF = entry({
  id: "handoff:h9",
  kind: "handoff",
  sourceId: "h9",
  title: "Update the store listing",
  ask: "retry",
  bots: [PLAY, { ...CHIEF, role: "origin" }],
});
const UNPLACED = [UNPLACED_APPROVAL, UNPLACED_QUESTION, STALLED_HANDOFF];

/** The approval and the question as the inbox holds them: asked in a run's own thread. */
function waitingInRunsOwnThread() {
  inbox = [
    {
      id: "a9",
      action: {
        botId: "play",
        toolRef: "composio-github/GITHUB_COMMIT_MULTIPLE_FILES",
        effect: "write",
        scope: "composio-github",
        threadId: "handed-run-thread",
        toolCallId: "call-commit",
        args: { repo: "play-listing", message: "Update the listing" },
        target: {},
        policy: {
          behaviour: "ask",
          source: "default",
          reason: "Changing things in an app asks you first.",
        },
      },
    },
  ];
  questions = [
    {
      id: "q9",
      botId: "play",
      threadId: "handed-run-thread",
      question: UNPLACED_QUESTION.title,
    },
  ];
}

/** Every row waiting on the person has a button or a link to press, by role. */
function expectEveryRowAnswerable(scope: HTMLElement) {
  const rows = [
    ...scope.querySelectorAll<HTMLElement>("[data-slot=task-list-entry]"),
  ].filter((row) => row.dataset.entryState === "needs_you");
  expect(rows.length).toBeGreaterThan(0);
  const dead = rows
    .filter(
      (row) =>
        within(row).queryAllByRole("button").length +
          within(row).queryAllByRole("link").length ===
        0,
    )
    .map((row) => row.dataset.entry);
  expect(dead).toEqual([]);
}

async function openSheet() {
  await draw(<NeedsYouPanel />);
  act(() => setNeedsYouOpen(true));
  return waitFor(() => {
    const found = document.querySelector("[data-needs-you-panel]");
    if (!found) throw new Error("the sheet isn't open");
    return found as HTMLElement;
  });
}

test("in the Needs you sheet, every row waiting on the person has an answer, whatever it came from", async () => {
  waitingInRunsOwnThread();
  list = listing(
    [...ENTRIES, ...UNPLACED].map((one, index) => ({
      ...one,
      rank: index + 1,
    })),
  );
  const sheet = await openSheet();
  const where = within(sheet);
  await where.findByRole("button", {
    name: `Answer: ${UNPLACED_QUESTION.title}`,
  });
  expectEveryRowAnswerable(sheet);

  // The hand-off that ran out of tries: Open goes to its Bot's Activity, where it is picked up.
  const open = where.getByRole("button", {
    name: `Open: ${STALLED_HANDOFF.title}`,
  });
  expect(placeOf(open)).toBe("/bots/cos/activity");

  // The approval: Review opens what it would do, whole, and its answers, under the row.
  const review = where.getByRole("button", {
    name: `Review: ${UNPLACED_APPROVAL.title}`,
  });
  expect(review.getAttribute("aria-expanded")).toBe("false");
  act(() => review.click());
  expect(review.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(
    review.getAttribute("aria-controls") ?? "",
  ) as HTMLElement;
  expect(within(panel).getByLabelText("What it would send")).toBeTruthy();
  const reads = listReads;
  // Found by the answer it sends (`data-decision`), never by its words.
  const allow = panel.querySelector<HTMLButtonElement>(
    "button[data-decision=allow_once]",
  );
  expect(allow).not.toBeNull();
  act(() => allow?.click());
  await waitFor(() =>
    expect(writes).toContain(
      `${approvalDecisionPath("a9")} ${JSON.stringify({ decision: "allow_once" })}`,
    ),
  );
  // Decided, the list is read again, so the row goes.
  await waitFor(() => expect(listReads).toBeGreaterThan(reads));
  // The sheet stays open: the answer was given in it.
  expect(document.querySelector("[data-needs-you-panel]")).not.toBeNull();

  // The question: Answer opens the box to answer in, and sends the answer.
  act(() =>
    where
      .getByRole("button", { name: `Answer: ${UNPLACED_QUESTION.title}` })
      .click(),
  );
  const dialog = await waitFor(() =>
    within(document.body).getByRole("dialog", {
      name: UNPLACED_QUESTION.title,
    }),
  );
  const box = within(dialog).getByRole("textbox", { name: "Your answer" });
  await userEvent.setup({ document }).type(box, "main");
  act(() =>
    (
      within(dialog).getByRole("button", {
        name: "Send answer",
      }) as HTMLButtonElement
    ).click(),
  );
  await waitFor(() =>
    expect(
      writes.some((one) => one.startsWith(questionResponsePath("q9"))),
    ).toBe(true),
  );
});

test("on All tasks every row waiting on the person has an answer, and a link to one opens it", async () => {
  waitingInRunsOwnThread();
  list = listing(
    [...ENTRIES, ...UNPLACED].map((one, index) => ({
      ...one,
      rank: index + 1,
    })),
  );
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
    "/chief-of-staff/tasks?entry=approval%3Aa9",
  );
  const review = await view.findByRole("button", {
    name: `Review: ${UNPLACED_APPROVAL.title}`,
  });
  // Opened on it from a link: what it would do and its answers are already in view.
  expect(review.getAttribute("aria-expanded")).toBe("true");
  const needs = (
    view.getByRole("heading", { name: /^Needs you/ }) as HTMLElement
  ).closest("section") as HTMLElement;
  await within(needs).findByRole("button", {
    name: `Answer: ${UNPLACED_QUESTION.title}`,
  });
  expectEveryRowAnswerable(needs);
});

test("a morning brief links what has nowhere else to open to its row on All tasks", async () => {
  list = listing(UNPLACED);
  brief = {
    id: "brief_2",
    botId: "cos",
    conversationId: "conv_cos",
    localDate: "2026-12-21",
    summary: "Three things need you this morning.",
    counts: { needsYou: 3, beingHandled: 0, done: 0, now: 2 },
    needsYou: UNPLACED.map((one) => ({
      entryId: one.id,
      title: one.title,
      speed: one.speed,
      bots: one.bots,
      firstStep: null,
      current: one,
    })),
    beingHandled: [],
    createdAt: "2026-12-21T08:01:00Z",
  };
  const view = await draw(<MorningBriefCard briefId="brief_2" />);
  const card = (await view.findByRole("region", {
    name: "Morning brief",
  })) as HTMLElement;
  await within(card).findByText(UNPLACED_QUESTION.title);
  for (const one of UNPLACED)
    expect(placeOf(within(card).getByRole("link", { name: one.title }))).toBe(
      `/chief-of-staff/tasks?entry=${one.id}`,
    );
});

/*
 * WHERE THE SERVER OFFERS IT, SOMETHING A BOT FOUND OPENS ON ITS OWN PAGE (docs/proactivity.md, "Your
 * Tasks list"): what the Bot found, where from, and the replies it suggests, in place of the page in
 * the app it came from. A server that doesn't say so keeps the link to the source, as before.
 */
const OFFERS_ITEM_PAGES = {
  edition: "team",
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  authProviders: [],
  ssoConfigured: false,
  ssoRequired: false,
  transcription: false,
  voice: false,
  durableHistory: true,
  builtInBots: true,
  isolatedBots: false,
  botComputers: false,
  itemConversations: true,
};

test("with the server offering item pages, a found item in the brief, on All tasks and in Needs you opens its page", async () => {
  offers = OFFERS_ITEM_PAGES;
  list = listing();
  brief = {
    id: "brief_1",
    botId: "cos",
    conversationId: "conv_cos",
    localDate: "2026-12-18",
    summary: "One thing needs you this morning.",
    counts: { needsYou: 1, beingHandled: 0, done: 0, now: 0 },
    needsYou: [
      {
        entryId: FOUND.id,
        title: FOUND.title,
        speed: FOUND.speed,
        bots: FOUND.bots,
        firstStep: null,
        current: FOUND,
      },
    ],
    beingHandled: [],
    createdAt: "2026-12-18T08:01:00Z",
  };
  const briefView = await draw(<MorningBriefCard briefId="brief_1" />);
  await waitFor(() =>
    expect(placeOf(briefView.getByRole("link", { name: FOUND.title }))).toBe(
      "/items/i1",
    ),
  );
  cleanup();

  const tasks = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  await waitFor(() =>
    expect(placeOf(tasks.getByRole("link", { name: FOUND.title }))).toBe(
      "/items/i1",
    ),
  );
  // What isn't a found item opens where it did.
  expect(placeOf(tasks.getByRole("link", { name: QUESTION.title }))).toBe(
    "/channel/conv_sales",
  );
  cleanup();

  setNeedsYouOpen(true);
  const panel = await draw(<NeedsYouPanel />);
  await waitFor(() =>
    expect(placeOf(panel.getByRole("link", { name: FOUND.title }))).toBe(
      "/items/i1",
    ),
  );
});

test("a found item already being worked on opens its conversation, wherever the server offers item pages", async () => {
  offers = OFFERS_ITEM_PAGES;
  const started = entry({
    id: "item:i2",
    title: "Send Robin the board deck",
    conversationId: "conv_robin",
    link: "https://mail.google.com/mail/u/0/#inbox/def",
  });
  list = listing([started]);
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  await view.findByText(started.title);
  await act(() => settleReactWork());
  expect(placeOf(view.getByRole("link", { name: started.title }))).toBe(
    "/channel/conv_robin",
  );
});

/*
 * EVERY ROW IN THE SHEET OPENS THE SAME PANEL, BESIDE IT (Guido, 2026-12-21). Something a Bot found,
 * a question, an approval: the row's words open it in a panel to the sheet's left, and the sheet stays
 * open, so the person goes down the list. A found item has one way in, its words: no Work on it
 * beside them. A question's answers are in the panel, not an Answer on its row.
 */
test("with item pages, every row in the sheet opens the panel beside it, and the sheet stays open", async () => {
  offers = OFFERS_ITEM_PAGES;
  waitingInRunsOwnThread();
  list = listing(
    [FOUND, UNPLACED_APPROVAL, UNPLACED_QUESTION].map((one, index) => ({
      ...one,
      rank: index + 1,
    })),
  );
  const sheet = await openSheet();
  const where = within(sheet);
  const found = await where.findByRole("link", { name: FOUND.title });
  await waitFor(() => expect(placeOf(found)).toBe("/items/i1"));
  expectEveryRowAnswerable(sheet);
  // One way in: no Work on it, no Answer on a row.
  expect(where.queryAllByRole("button", { name: "Work on it" })).toEqual([]);
  expect(where.queryAllByRole("button", { name: /^Answer/ })).toEqual([]);

  await act(() => userEvent.click(found));
  await waitFor(() =>
    expect(document.querySelector("[data-item-dialog]")).not.toBeNull(),
  );
  expect(document.querySelector("[data-needs-you-panel]")).not.toBeNull();

  // The approval: what it would do, and its answers, in the same panel.
  await act(() =>
    userEvent.click(
      where.getByRole("button", { name: UNPLACED_APPROVAL.title }),
    ),
  );
  const panel = () =>
    within(document.querySelector("[data-item-dialog]") as HTMLElement);
  expect(await panel().findByRole("button", { name: /^Allow/ })).toBeTruthy();
  expect(document.querySelector("[data-needs-you-panel]")).not.toBeNull();

  // The question: what the Bot asked, and the box to answer in.
  await act(() =>
    userEvent.click(
      where.getByRole("button", { name: UNPLACED_QUESTION.title }),
    ),
  );
  expect(
    await panel().findByRole("heading", {
      name: /Play Store Manager is asking you/,
    }),
  ).toBeTruthy();
  expect(panel().getByText(UNPLACED_QUESTION.title)).toBeTruthy();
});

test("closing the sheet closes the panel beside it, and it doesn't come back when the sheet opens again", async () => {
  offers = OFFERS_ITEM_PAGES;
  waitingInRunsOwnThread();
  list = listing([UNPLACED_QUESTION]);
  const sheet = await openSheet();
  const row = await within(sheet).findByRole("button", {
    name: UNPLACED_QUESTION.title,
  });
  await act(() => userEvent.click(row));
  await waitFor(() =>
    expect(document.querySelector("[data-item-dialog]")).not.toBeNull(),
  );
  act(() => setNeedsYouOpen(false));
  await waitFor(() =>
    expect(document.querySelector("[data-item-dialog]")).toBeNull(),
  );
  act(() => setNeedsYouOpen(true));
  await waitFor(() =>
    expect(document.querySelector("[data-needs-you-panel]")).not.toBeNull(),
  );
  await act(() => settleReactWork());
  expect(document.querySelector("[data-item-dialog]")).toBeNull();
});
