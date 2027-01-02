import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageOptions } from "@/components/channels/composer/message-options";
import { useMainChatView } from "@/components/main-chat/use-main-chat-view";
import { MessageBoxPlus } from "@/components/message-box/message-box";
import { authKeys } from "@/lib/auth/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { driverChanged } from "@/lib/channels/use-channel-events";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { conversationPath, problem, TASKS_PATH } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * HAND BACK IS OFFERED WHEREVER THE PERSON TOOK A THREAD OVER, IN EVERY KIND OF THREAD.
 *
 * One rule (`canHandBack`), read from the conversation as the server says it: a thread the person
 * took over from its Bot, and still drives, offers Hand back on the message box's +, which says so
 * ("Attach a file or hand back to {Bot}", as the design's does). For every kind of thread:
 *
 * - a main chat: never taken over, so never Hand back (nor Take over);
 * - a subthread its Bot drives, and a job's own thread (a task's conversation): after Take over,
 *   live in the tab that took it over; after a reload, from the server's read; and in another tab,
 *   the moment the live event says who drives it now.
 *
 * FOUND ON STAGING (1.5, build 353): after Take over of a job's thread, a person found Hand back
 * nowhere: the + that held it still said only "Message options". And a tab that heard of the take over
 * from the live event read the person driving but never that they took it over, so it offered no
 * Hand back until a reload.
 *
 * Everything below `fetch` is real: the hooks, the generated client, the query cache.
 */
const NativeResponse = globalThis.Response;
const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };
const RESEARCH = {
  id: "research",
  name: "Research",
  seed: "research",
  finish: null,
};
const MAIN = "main-ledger";

type Kind = "main" | "subthread" | "job";
/** The threads the server keeps, with who drives each and its run, and the Bot that works there. */
const threads: Record<
  string,
  {
    kind: Kind;
    name: string;
    driver: string;
    tookOver: boolean;
    run: number;
    bot?: string;
    /** The name of the job done there, for a job's thread. */
    job?: string;
  }
> = {};
let asked: { path: string; body: unknown }[] = [];
let originalFetch: typeof fetch;

function fresh() {
  threads[MAIN] = {
    kind: "main",
    name: "Ledger",
    driver: "person",
    tookOver: false,
    run: 0,
  };
  threads["sub-pricing"] = {
    kind: "subthread",
    name: "Pricing page draft",
    driver: "bot",
    tookOver: false,
    run: 3,
  };
  threads["job-doors"] = {
    kind: "job",
    name: "Check tonight's doors time",
    driver: "bot",
    tookOver: false,
    run: 0,
  };
}

const conversation = (id: string) => {
  const thread = threads[id];
  if (!thread) return null;
  return {
    id,
    name: thread.name,
    botIds: [thread.bot ?? LEDGER.id],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    driver: thread.driver,
    ...(thread.kind === "main"
      ? { main: true }
      : {
          originConversationId: MAIN,
          tookOver: thread.tookOver,
          run: thread.run,
        }),
  };
};

/** The job's own task, waiting on the person while its Bot drives; stopped by them once taken over. */
const jobTask = () => ({
  id: "task-doors",
  title: "Check tonight's doors time",
  status: threads["job-doors"]?.tookOver ? "failed" : "needs_input",
  stoppedAt: threads["job-doors"]?.tookOver ? "2027-01-01T12:00:00.000Z" : null,
  botId: LEDGER.id,
  conversationId: "job-doors",
  originConversationId: MAIN,
});

/** The jobs of the threads that name theirs (`job`): each stopped by the person once taken over. */
const namedJobs = () =>
  Object.entries(threads).flatMap(([id, thread]) =>
    thread.job === undefined
      ? []
      : [
          {
            id: `task-${id}`,
            title: thread.job,
            status: thread.tookOver ? "failed" : "working",
            stoppedAt: thread.tookOver ? "2027-01-01T12:00:00.000Z" : null,
            botId: thread.bot ?? LEDGER.id,
            conversationId: id,
            originConversationId: MAIN,
            updatedAt: "2027-01-01T12:00:00.000Z",
          },
        ],
  );

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("org-1");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === TASKS_PATH && method === "GET")
        return NativeResponse.json({
          tasks: [jobTask(), ...namedJobs()],
          nextCursor: null,
        });
      for (const id of Object.keys(threads)) {
        const thread = threads[id];
        if (!thread) continue;
        if (url.pathname === conversationPath(id) && method === "GET")
          return NativeResponse.json({ conversation: conversation(id) });
        const change = (to: string, tookOver: boolean) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            expectedRun: number;
          };
          asked.push({ path: url.pathname, body });
          if (thread.kind === "main")
            return problem(
              409,
              "Only a subthread of your main chat changes hands.",
              "NOT_A_SUBTHREAD",
            );
          if (body.expectedRun !== thread.run)
            return problem(
              409,
              "Somebody else changed who drives this subthread.",
              "DRIVER_CHANGED",
            );
          thread.driver = to;
          thread.tookOver = tookOver;
          thread.run += 1;
          return NativeResponse.json({
            conversationId: id,
            driver: thread.driver,
            tookOver: thread.tookOver,
            run: thread.run,
          });
        };
        if (url.pathname === conversationPath(id, "/take-over"))
          return change("person", true);
        if (url.pathname === conversationPath(id, "/hand-back"))
          return change("bot", false);
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  asked = [];
  window.localStorage.clear();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** Signed in, the redesign on, and a server that offers main chats. */
function offerMainChats() {
  queryClient.setQueryData(authKeys.currentUser(), { id: "person-1" });
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
}

/** The conversation screen as far as who drives it: the bar in place of the box, or the box with its +. */
function Thread({ id }: { id: string }) {
  const channel = useQuery(channelQueryOptions(id)).data;
  const view = useMainChatView({
    channel: channel ?? {
      id,
      name: "",
      agentIds: [],
      threadId: "",
      active: true,
      lastMessageAt: null,
    },
    agent: { subscribe: () => ({ unsubscribe: () => undefined }) },
    messages: [],
    bots: new Map([
      [LEDGER.id, LEDGER],
      [RESEARCH.id, RESEARCH],
    ]),
  });
  if (!channel) return null;
  const rows = [
    ...(view.composerMenuRows ?? []),
    // The box's own row beside it, as the message box adds one: it never names itself.
    {
      id: "mention",
      label: "Mention a Bot",
      onSelect: () => undefined,
    },
  ];
  /*
   * Both message boxes' +, each with the same rows: today's (`MessageOptions`) and the new design's
   * (`MessageBoxPlus`). FOUND IN A REAL BROWSER: the new design's + drew its own tooltip, so a fix
   * to one + alone left the other saying only "Message options".
   */
  return (
    <div>
      {view.aboveComposer}
      {view.inPlaceOfComposer ?? (
        <>
          <fieldset aria-label="Today's message box">
            <MessageOptions
              attachments
              disabled={false}
              iconClassName="size-4"
              onAttach={() => undefined}
              rows={rows}
            />
          </fieldset>
          <fieldset aria-label="Message box">
            <MessageBoxPlus
              attachments
              disabled={false}
              menuRows={rows}
              onAttach={() => undefined}
            />
          </fieldset>
        </>
      )}
    </div>
  );
}

/** Each box's +, by the box it sits in. */
async function pluses(view: Opened) {
  return Promise.all(
    ["Today's message box", "Message box"].map(async (box) =>
      within(await view.findByRole("group", { name: box })).getByRole(
        "button",
        { name: "Message options" },
      ),
    ),
  );
}

function open(id: string) {
  offerMainChats();
  return render(
    <QueryClientProvider client={queryClient}>
      <Thread id={id} />
    </QueryClientProvider>,
  );
}

type Opened = ReturnType<typeof open>;

/** Hand back offered: every box's + says so, and its menu has the row. */
async function expectHandBack(view: Opened) {
  await waitFor(async () => {
    for (const plus of await pluses(view))
      expect(plus.getAttribute("title")).toBe(
        "Attach a file or hand back to Ledger",
      );
  });
  const [, plus] = await pluses(view);
  if (!plus) throw new Error("no + in the new design's box");
  await userEvent.setup({ document }).click(plus);
  // The row carries the Bot's orb, named for it, before its words.
  await view.findByRole("menuitem", { name: /Hand back to Ledger$/ });
}

for (const [kind, id] of [
  ["subthread its Bot drives", "sub-pricing"],
  ["job's own thread", "job-doors"],
] as const) {
  test(`a ${kind}: Hand back is offered after Take over, live and after a reload`, async () => {
    fresh();
    const before = threads[id]?.run;
    let view = open(id);
    const takeOver = await view.findByRole("button", { name: "Take over" });
    // While its Bot drives there is no box, so no Hand back.
    expect(view.queryByRole("menuitem", { name: /^Hand back/ })).toBeNull();
    await userEvent.setup({ document }).click(takeOver);
    await expectHandBack(view);
    expect(asked).toEqual([
      {
        path: conversationPath(id, "/take-over"),
        body: { expectedRun: before },
      },
    ]);

    // A reload: nothing held but what the server says.
    cleanup();
    queryClient.clear();
    view = open(id);
    await expectHandBack(view);
  });

  test(`a ${kind}: another tab offers Hand back the moment the live event says the person took it over`, async () => {
    fresh();
    const view = open(id);
    await view.findByRole("button", { name: "Take over" });
    // Taken over somewhere else: the server changed, and this tab hears only the live event.
    const thread = threads[id];
    if (!thread) throw new Error("no thread");
    thread.driver = "person";
    thread.tookOver = true;
    thread.run += 1;
    driverChanged(queryClient, {
      channelId: id,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      driver: "person",
      run: thread.run,
    });
    await expectHandBack(view);
    expect(asked).toEqual([]);
  });
}

/*
 * FOUND ON STAGING (1.5, build 358): a job's thread named after its Bot gave the dialog "Hand back General
 * Assistant to General Assistant?". The work is the job's own name, else the thread's, never the Bot's own name, so
 * no Bot is said twice, whether the job's Bot is the chat's Bot or another one.
 */
for (const [kind, bot, job, title] of [
  [
    "a job of the chat's own Bot, its thread named after the Bot",
    LEDGER,
    "Today's museum hours",
    "Hand back Today's museum hours to Ledger?",
  ],
  [
    "a job of another Bot, its thread named after that Bot",
    RESEARCH,
    "Today's museum hours",
    "Hand back Today's museum hours to Research?",
  ],
  [
    "a thread named after its Bot, with no job to name",
    LEDGER,
    undefined,
    "Hand back to Ledger?",
  ],
] as const)
  test(`the Hand back dialog names the work, then the Bot, once: ${kind}`, async () => {
    fresh();
    threads["job-named"] = {
      kind: "job",
      name: bot.name,
      driver: "person",
      tookOver: true,
      run: 2,
      bot: bot.id,
      ...(job ? { job } : {}),
    };
    const view = open("job-named");
    const [, plus] = await pluses(view);
    if (!plus) throw new Error("no + in the new design's box");
    await waitFor(() =>
      expect(plus.getAttribute("title")).toBe(
        `Attach a file or hand back to ${bot.name}`,
      ),
    );
    const user = userEvent.setup({ document });
    await user.click(plus);
    await user.click(
      await view.findByRole("menuitem", {
        name: new RegExp(`Hand back to ${bot.name}$`),
      }),
    );
    const dialog = await view.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByRole("heading").textContent).toBe(title),
    );
  });

test("a main chat is never taken over, so it never offers Hand back", async () => {
  fresh();
  const view = open(MAIN);
  const both = await pluses(view);
  for (const plus of both)
    expect(plus.getAttribute("title")).toBe("Message options");
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  const [, plus] = both;
  if (!plus) throw new Error("no + in the new design's box");
  await userEvent.setup({ document }).click(plus);
  await view.findByRole("menuitem", { name: "Mention a Bot" });
  expect(view.queryByRole("menuitem", { name: /^Hand back/ })).toBeNull();
});
