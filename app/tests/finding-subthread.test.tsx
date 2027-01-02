import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  useFindingHead,
  withOneFailureNotice,
} from "@/components/channels/finding-origin";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { answerBotsList } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A FINDING'S SUBTHREAD, AS THE NEW DESIGN OPENS IT (its `fix` scene), from what the server keeps.
 *
 * Found on staging's E2E (1 Jan 2027): a worked finding's row in the Inbox opened a subthread titled
 * "New subthread" with only the Bot's intro. Work on it keeps, at the top of the subthread, the app's
 * own line naming the item (`shared/turn-origin.ts`, kind `item`, the same line a real turn writes),
 * then the Bot's answer as its own message. The new design draws that line as the finding: "Found by
 * a proactive check" leading to the Bot's checks, the finding's words as its Bot's message, and what
 * the Bot was asked as the design's message "sent by {Bot}", with the Bot's answer after it. A reply
 * the person wrote on the finding's page is their own message instead.
 *
 * The server is a stand-in at the fetch boundary, answering at the spec's addresses and in its shapes:
 * the finding (getCheckInItem) and the Bots list (listBots).
 */
const ITEM = "item_trial";
const FINDING = {
  id: ITEM,
  botId: "ledger",
  checkInId: "check_in_1",
  title: "Fix the trial length in the launch analysis",
  detail:
    "The launch analysis says **30-day trial**, but the pricing page and the launch email both say 14 days.",
  sourceApp: "Google Docs",
  sourceRef: null,
  sourceLink: null,
  status: "started",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: "2026-12-31T09:00:00.000Z",
};
const ANSWER =
  'I changed both places in the analysis to "14-day trial". Nothing else needed it.';

/** The subthread Work on it made for the finding. */
const SUBTHREAD = "sub_trial";

/** Work on it's task, as listTasks answers it: its conversation, and its link to the finding. */
function workOnIt(status: "working" | "failed", failure: string | null) {
  return {
    id: "task_trial",
    botId: "ledger",
    conversationId: SUBTHREAD,
    threadId: "thread_trial",
    title: FINDING.title,
    why: FINDING.detail,
    origin: "check_in",
    suggestionId: ITEM,
    sourceApp: "Google Docs",
    sourceLink: null,
    originConversationId: null,
    status,
    failure,
    failedAt: status === "failed" ? "2026-12-31T09:05:00.000Z" : null,
    canTryAgain: true,
    next: null,
    resolvedAt: null,
    createdAt: "2026-12-31T09:01:00.000Z",
    updatedAt: "2026-12-31T09:05:00.000Z",
  };
}

/** What listTasks answers now, and every retryTask sent. */
let task = workOnIt("working", null);
const retried: string[] = [];

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          redesign: true,
        });
      if (path === `${ORGANIZATION_PATH}/check-in-items/${ITEM}`)
        return Response.json({ checkInItem: FINDING });
      if (path === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [task], nextCursor: null });
      if (
        path === `${ORGANIZATION_PATH}/tasks/${task.id}/retry` &&
        init?.method === "POST"
      ) {
        retried.push(task.id);
        task = workOnIt("working", null);
        return Response.json({ task });
      }
      const bots = answerBotsList(input, init, {
        visible: [
          {
            id: "ledger",
            name: "Ledger",
            avatarSeed: "ledger",
            finish: "gold",
          },
        ],
      });
      if (bots) return bots;
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => cleanup());

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

/**
 * The subthread as the conversation draws it (channel-chat.tsx): its transcript, headed, where its
 * turn never named the finding, by the finding from its task's link (`useFindingHead`), and a turn
 * that couldn't finish said over the box.
 */
function Subthread({
  messages,
  said,
}: {
  messages: Message[];
  said: Said | undefined;
}) {
  const finding = useFindingHead(SUBTHREAD, messages, true, false);
  // What else the conversation heard of the failure, through its one rule (`withOneFailureNotice`).
  const { ending, refusals } = withOneFailureNotice(
    finding,
    said?.ending ?? null,
    said?.refusals ?? new Map(),
  );
  return (
    <>
      <ChatTranscript
        messages={messages}
        refusals={refusals}
        {...(ending ? { stopped: ending } : {})}
        {...(finding.head ? { intro: finding.head } : {})}
      />
      {finding.failure}
    </>
  );
}

/**
 * What the conversation itself heard of a failure: how the latest turn ended, turns refused, and
 * what the person sent after the Bot's answer, if anything.
 */
type Said = {
  ending?: { message: string };
  refusals?: ReadonlyMap<string, string>;
  later?: string;
};

/** The subthread's transcript as the server keeps it: the app's line for the item, the Bot's answer. */
function transcript(origin: Record<string, unknown> | null, said?: Said) {
  const messages = (
    origin === null
      ? []
      : [
          {
            id: `turn-origin:${ITEM}`,
            role: "activity",
            activityType: TURN_ORIGIN_ACTIVITY,
            content: {
              kind: "item",
              itemId: ITEM,
              title: FINDING.title,
              ...origin,
            },
          },
          { id: "answer", role: "assistant", content: ANSWER },
          ...(said?.later === undefined
            ? []
            : [{ id: "later", role: "user", content: said.later }]),
        ]
  ) as Message[];
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/channel/${SUBTHREAD}`],
    }),
    routeTree: createRootRoute({
      component: () => (
        <CopilotKitProvider runtimeUrl="http://openbot.invalid/api/copilotkit">
          <Subthread messages={messages} said={said} />
        </CopilotKitProvider>
      ),
    }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a worked finding's subthread opens on the finding: found by a proactive check, its words, the Bot's ask, then its answer", async () => {
  const view = transcript({});
  // What the Bot was asked, as the design's message sent by the Bot: the finding, in its words.
  const sent = await view.findByRole("group", { name: "Sent by Ledger" });
  expect(within(sent).getByText(FINDING.title)).toBeTruthy();

  // The context line, leading to the Bot's proactive checks.
  const found = await view.findByRole("link", {
    name: "Found by a proactive check",
  });
  expect(found.getAttribute("href")).toBe("/bots/ledger/proactivity");

  // The finding's words, as its Bot's message, drawn as the Bot's replies are.
  const words = await view.findByText("30-day trial");
  expect(words.closest('[data-slot="finding-words"]')).toBeTruthy();

  // In the design's order: context line, the finding, the ask, the Bot's answer.
  const text = view.container.textContent ?? "";
  const at = (words: string) => text.indexOf(words);
  expect(at("Found by a proactive check")).toBeGreaterThanOrEqual(0);
  expect(at("Found by a proactive check")).toBeLessThan(at("30-day trial"));
  expect(at("30-day trial")).toBeLessThan(at(FINDING.title));
  expect(at(FINDING.title)).toBeLessThan(at("I changed both places"));

  // Nothing in the person's name they didn't type.
  expect(view.container.querySelector('[data-role="user"]')).toBeNull();
  expect(view.queryByText("You asked it to work on")).toBeNull();
});

/*
 * SEEN IN REAL USE: a finding's subthread whose turn never ran held no message, so
 * nothing named the finding, and it opened as an empty new subthread with the Bot's starter. Its task
 * still links to the finding: the subthread is headed by the finding from that link.
 */
test("a finding's subthread whose turn never ran still opens on the finding, from its task's link", async () => {
  task = workOnIt("working", null);
  const view = transcript(null);
  const found = await view.findByRole("link", {
    name: "Found by a proactive check",
  });
  expect(found.getAttribute("href")).toBe("/bots/ledger/proactivity");
  const words = await view.findByText("30-day trial");
  expect(words.closest('[data-slot="finding-words"]')).toBeTruthy();
  const sent = await view.findByRole("group", { name: "Sent by Ledger" });
  expect(within(sent).getByText(FINDING.title)).toBeTruthy();
  // Nothing failed, so nothing says so.
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a finding's subthread whose turn couldn't finish says so under the finding, and Try again runs it again", async () => {
  task = workOnIt("failed", "the AI provider didn't answer");
  retried.length = 0;
  const view = transcript(null);
  await view.findByText("30-day trial");
  const failed = await view.findByText("The AI provider didn't answer.");
  expect(failed.closest('[data-slot="finding-turn-failed"]')).toBeTruthy();
  const again = await view.findByRole("button", { name: "Try again" });
  again.click();
  await waitFor(() => expect(retried).toEqual(["task_trial"]));
});

test("a subthread whose turn named the finding is headed once, by that line, not again from its task", async () => {
  task = workOnIt("working", null);
  const view = transcript({});
  await view.findByText("30-day trial");
  await settleReactWork();
  expect(
    view.getAllByRole("link", { name: "Found by a proactive check" }),
  ).toHaveLength(1);
  expect(view.container.querySelector('[data-slot="finding-head"]')).toBeNull();
});

/*
 * SEEN IN REAL USE: the turn named the finding, then the AI provider refused it, and the
 * subthread said nothing: the worker ran it, so the browser never heard it fail. Said once, from the
 * task, with Try again, the finding still heading it once.
 */
test("a subthread whose named turn couldn't finish says so once, with Try again", async () => {
  task = workOnIt("failed", "your AI provider refused the request");
  retried.length = 0;
  const view = transcript({});
  await view.findByText("30-day trial");
  const failed = await view.findByText("Your AI provider refused the request.");
  expect(failed.closest('[data-slot="finding-turn-failed"]')).toBeTruthy();
  expect(
    view.container.querySelectorAll('[data-slot="finding-turn-failed"]'),
  ).toHaveLength(1);
  expect(view.container.querySelector('[data-slot="finding-head"]')).toBeNull();
  (await view.findByRole("button", { name: "Try again" })).click();
  await waitFor(() => expect(retried).toEqual(["task_trial"]));
  task = workOnIt("working", null);
});

/*
 * People met this: the provider refused the finding's work, and the subthread said so twice:
 * Couldn't finish with Try again over the box, and the transcript's own notice under the ask.
 * One failure, one notice: the finding's.
 */
const SAID_TWICE =
  "Anthropic couldn't answer this request. It has been reported.";

test("a finding's work that couldn't finish has one notice, its Couldn't finish, never the transcript's as well", async () => {
  task = workOnIt("failed", "your AI provider refused the request");
  const view = transcript(
    {},
    {
      ending: { message: SAID_TWICE },
      refusals: new Map([[`turn-origin:${ITEM}`, SAID_TWICE]]),
    },
  );
  await view.findByText("Your AI provider refused the request.");
  await settleReactWork();
  expect(
    view.container.querySelectorAll('[data-slot="finding-turn-failed"]'),
  ).toHaveLength(1);
  expect(
    view.queryAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(0);
  expect(view.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  task = workOnIt("working", null);
});

test("after a finding's work couldn't finish, a message the person sent that fails keeps its own notice", async () => {
  task = workOnIt("failed", "your AI provider refused the request");
  const view = transcript(
    {},
    { later: "Try it with 14 days.", ending: { message: SAID_TWICE } },
  );
  await view.findByText("Your AI provider refused the request.");
  await view.findByText("Try it with 14 days.");
  await settleReactWork();
  expect(
    view.container.querySelectorAll('[data-slot="finding-turn-failed"]'),
  ).toHaveLength(1);
  expect(
    view.getAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(1);
  task = workOnIt("working", null);
});

test("while a finding's work goes on, a turn the transcript says ended keeps its own notice", async () => {
  task = workOnIt("working", null);
  const view = transcript({}, { ending: { message: SAID_TWICE } });
  await view.findByText("30-day trial");
  expect(
    await view.findAllByRole("group", { name: "How the turn ended" }),
  ).toHaveLength(1);
  expect(
    view.container.querySelector('[data-slot="finding-turn-failed"]'),
  ).toBeNull();
});

test("a reply the person wrote on the finding's page is their own message under the finding, never the Bot's ask", async () => {
  const view = transcript({ reply: "Change it to 14 days in both places." });
  await view.findByText("30-day trial");
  const reply = await view.findByText("Change it to 14 days in both places.");
  expect(reply.getAttribute("data-slot")).toBe("turn-origin-reply");
  expect(view.queryByRole("group", { name: /^Sent by / })).toBeNull();
  const text = view.container.textContent ?? "";
  expect(text.indexOf("30-day trial")).toBeLessThan(
    text.indexOf("Change it to 14 days"),
  );
  expect(text.indexOf("Change it to 14 days")).toBeLessThan(
    text.indexOf("I changed both places"),
  );
});
