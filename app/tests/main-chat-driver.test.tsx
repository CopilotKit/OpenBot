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
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer/composer";
import { MessageOptions } from "@/components/channels/composer/message-options";
import { forgetOutgoing } from "@/components/channels/composer/outgoing";
import {
  conversationQueueKey,
  forgetQueuedMessages,
  setQueuedIn,
} from "@/components/channels/composer/queue-store";
import {
  conversationDraftKey,
  hasUnsentDraft,
  putWordsInBox,
} from "@/components/channels/composer/saved-draft";
import { JobStoppedByYou } from "@/components/channels/cut-off-word";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { transcriptClosing } from "@/components/main-chat/job-ended";
import {
  type MainChatViewInput,
  useMainChatView,
} from "@/components/main-chat/use-main-chat-view";
import { authKeys } from "@/lib/auth/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  conversationPath,
  problem,
  TASKS_PATH,
  taskPath,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";
import { whenReady } from "./stop-when-ready";

/**
 * WHO DRIVES A SUBTHREAD, AND HANDING IT OVER, AS A PERSON DOES IT.
 *
 * A subthread a Bot started for its work is the Bot's: in place of the message box, "{Bot} is
 * driving" and Take over. Taking over names the run this tab last read, so when another tab or
 * person moved first the server refuses it, the refusal is said, and the subthread is read again to
 * show who drives it now. A subthread the person took over has Hand back in the message box's +
 * menu: its dialog says why it can't go ahead while a message waits, and otherwise hands it back with
 * what the Bot should do next.
 *
 * Everything below `fetch` is real: the hooks, the generated client, the query cache. The server here
 * keeps the subthread's driver and run, and refuses a change named against an older run, as the API
 * says it does.
 */
const NativeResponse = globalThis.Response;
const SUBTHREAD = "sub-pricing";
const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };

type Driven = { driver: string; tookOver: boolean; run: number };
let server: Driven;
/** The person's jobs as the task list answers them: the subthread's own, while one is there. */
let jobs: {
  id: string;
  title: string;
  status: string;
  stoppedAt: string | null;
  /** Where it stands as a job, from a server that says so; absent from an older one. */
  jobState?: string;
  failure?: string | null;
  /** The line the job ended on, where the server serves one. */
  ending?: { text: string; at: string } | null;
  botId: string;
  conversationId: string;
  originConversationId: string;
}[] = [];
/** Each read of the job list, as the statuses it answered. */
let listReads: string[][] = [];
/** The Bot's job in the subthread, at work. */
const subthreadJob = () => ({
  id: "task-pricing",
  title: "Pricing page draft",
  status: "working",
  stoppedAt: null,
  botId: "ledger",
  conversationId: SUBTHREAD,
  originConversationId: "main-ledger",
});
let asked: { path: string; body: unknown }[] = [];
/** Uploads in the air, each waiting to be let land. */
const uploads: (() => void)[] = [];
let originalFetch: typeof fetch;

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
      if (url.pathname === conversationPath(SUBTHREAD) && method === "GET")
        return NativeResponse.json({
          conversation: {
            id: SUBTHREAD,
            name: "Pricing page draft",
            botIds: [LEDGER.id],
            threadId: "thread-pricing",
            active: true,
            lastMessageAt: null,
            originConversationId: "main-ledger",
            ...server,
          },
        });
      if (url.pathname === conversationPath(SUBTHREAD, "/messages"))
        return NativeResponse.json({ messages: [], nextCursor: null });
      // The person's jobs, and Stop on one: it reads stopped by them from then on.
      if (url.pathname === TASKS_PATH && method === "GET") {
        listReads.push(jobs.map((job) => job.status));
        return NativeResponse.json({ tasks: jobs, nextCursor: null });
      }
      const stopping = jobs.find(
        (job) => url.pathname === taskPath(job.id, "/stop"),
      );
      if (stopping && method === "POST") {
        asked.push({ path: url.pathname, body: null });
        stopping.status = "failed";
        stopping.stoppedAt = "2027-01-01T12:00:00.000Z";
        return NativeResponse.json({ task: stopping });
      }
      const change = (to: string, tookOver: boolean) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          expectedRun: number;
        };
        asked.push({ path: url.pathname, body });
        if (body.expectedRun !== server.run)
          return problem(
            409,
            "Someone else changed who drives this subthread.",
            "DRIVER_CHANGED",
          );
        server = { driver: to, tookOver, run: server.run + 1 };
        return NativeResponse.json({ conversationId: SUBTHREAD, ...server });
      };
      if (url.pathname === conversationPath(SUBTHREAD, "/take-over")) {
        // As the server does: the Bot's turn there stops, and its job reads stopped by the person.
        for (const job of jobs) {
          job.status = "failed";
          job.stoppedAt = "2027-01-01T12:00:00.000Z";
        }
        return change("person", true);
      }
      if (url.pathname === conversationPath(SUBTHREAD, "/hand-back"))
        return change("bot", false);
      // A file put on the box: held in the air until the test lets it land.
      if (
        url.pathname === conversationPath(SUBTHREAD, "/attachments") &&
        method === "POST"
      ) {
        const file = (init?.body as FormData | undefined)?.get("file") as File;
        await new Promise<void>((resolve) => uploads.push(resolve));
        return NativeResponse.json(
          {
            id: `row-${file.name}`,
            name: file.name,
            mimeType: "text/plain",
            sizeBytes: file.size,
          },
          { status: 201 },
        );
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  setSystemTime();
  asked = [];
  jobs = [];
  listReads = [];
  for (const land of uploads.splice(0)) land();
  forgetQueuedMessages();
  forgetOutgoing();
  window.localStorage.clear();
  queryClient.clear();
});

/** Somebody signed in (in the organization set up front): what the box keeps its draft and queue under. */
function signIn() {
  queryClient.setQueryData(authKeys.currentUser(), { id: "person-1" });
}

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** The redesign on, and a server that offers main chats, as getDeployment says them. */
function offerMainChats() {
  signIn();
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

const NO_EVENTS: MainChatViewInput["agent"] = {
  subscribe: () => ({ unsubscribe: () => undefined }),
};
const BOTS = new Map([[LEDGER.id, LEDGER]]);

/**
 * What the conversation screen draws from the view: its transcript, when it has one, inside what the
 * view says of its job (`ConversationView` wraps it the same way); then the stack, then the bar or
 * the box with its +.
 */
function Screen({
  channel,
  more,
  transcript,
}: {
  channel: AgentChannel;
  more?: Partial<MainChatViewInput>;
  transcript?: Message[];
}) {
  const view = useMainChatView({
    channel,
    agent: NO_EVENTS,
    messages: transcript ?? [],
    bots: BOTS,
    ...more,
  });
  return (
    <div>
      {transcript ? (
        <JobStoppedByYou.Provider value={view.jobStoppedByYou === true}>
          <CopilotKitProvider>
            <ChatTranscript
              busy={false}
              messages={transcript}
              restoring={false}
              {...transcriptClosing(view.jobEnded, false)}
            />
          </CopilotKitProvider>
        </JobStoppedByYou.Provider>
      ) : null}
      {view.aboveComposer}
      {view.inPlaceOfComposer ?? (
        <fieldset aria-label="Message box">
          <MessageOptions
            attachments
            disabled={false}
            iconClassName="size-4"
            onAttach={() => undefined}
            rows={view.composerMenuRows ?? []}
          />
        </fieldset>
      )}
    </div>
  );
}

function Subthread({
  more,
  transcript,
}: {
  more?: Partial<MainChatViewInput>;
  transcript?: Message[];
}) {
  const channel = useQuery(channelQueryOptions(SUBTHREAD)).data;
  return channel ? (
    <Screen
      channel={channel}
      {...(more ? { more } : {})}
      {...(transcript ? { transcript } : {})}
    />
  ) : null;
}

function draw(more?: Partial<MainChatViewInput>, transcript?: Message[]) {
  offerMainChats();
  return render(
    <QueryClientProvider client={queryClient}>
      <Subthread
        {...(more ? { more } : {})}
        {...(transcript ? { transcript } : {})}
      />
    </QueryClientProvider>,
  );
}

/**
 * A message waiting in the subthread's queue, where its message box parks one (`queueKey`, under the
 * same name the conversation screen gives it), or the queue emptied.
 */
function queue(count: number) {
  setQueuedIn(
    conversationQueueKey(SUBTHREAD),
    Array.from({ length: count }, (_, index) => ({
      id: `queued-${index}`,
      text: "Use the March numbers.",
      commandIds: [],
      attachments: [],
    })),
  );
}

test("a subthread its Bot drives shows who is driving in place of the box; Take over gives the person the box", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  const view = draw();
  const takeOver = await view.findByRole("button", { name: "Take over" });
  expect(view.getByText("Ledger")).toBeTruthy();
  expect(view.queryByRole("group", { name: "Message box" })).toBeNull();

  await userEvent.setup({ document }).click(await whenReady(takeOver));
  await view.findByRole("group", { name: "Message box" });
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  // Named against the run this tab read.
  expect(asked).toEqual([
    {
      path: conversationPath(SUBTHREAD, "/take-over"),
      body: { expectedRun: 3 },
    },
  ]);
  expect(view.getByRole("status").textContent).toBe(
    "You took over Pricing page draft. You can send a message.",
  );
});

/*
 * FOUND ON STAGING (1 Jan 2027): a subthread its Bot drove had Take over and nothing else, so the job
 * working there could not be stopped from where it ran. As Claude Code stops a background subagent
 * from its own row, the bar has the job's Stop, named for it, and it is the job's server stop.
 */
test("a subthread whose Bot is at work has the job's own Stop beside Take over: one stop, and it goes", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  jobs = [subthreadJob()];
  const view = draw();
  const stop = await view.findByRole("button", {
    name: "Stop Pricing page draft",
  });
  expect(view.getByRole("button", { name: "Take over" })).toBeTruthy();

  await userEvent.setup({ document }).click(await whenReady(stop));
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Stop Pricing page draft" }),
    ).toBeNull(),
  );
  expect(asked).toEqual([
    { path: taskPath("task-pricing", "/stop"), body: null },
  ]);
  expect(view.getByRole("status").textContent).toBe(
    "You stopped Pricing page draft.",
  );
  // Stopped, the job is over: no driver bar at all, so nothing offers to take it over or stop it.
  await view.findByRole("group", { name: "Message box" });
  expect(driverBar(view)).toBeNull();
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  expect(asked).toHaveLength(1);
});

/** The subthread's driver bar, or null where there is none. */
function driverBar(view: ReturnType<typeof render>) {
  return view.container.querySelector('[data-slot="driver-bar"]');
}

/*
 * FOUND ON STAGING (1.5): a job whose request at the Bot's browser ended with nobody answering it,
 * and then one the person stopped, still read "{Bot} is driving" with Take over: the bar read who
 * drives the subthread and never whether its job was still going. A subthread's Bot drives it only
 * while its job is under way, so once the job has ended, however it ended, there is no driver bar at
 * all (no "is driving", no Take over, no Stop), and the box is the person's. Read by the job's state,
 * and by the status an older server says.
 */
for (const ended of [
  {
    what: "couldn't finish: its request at the Bot's browser ended",
    job: {
      status: "failed",
      jobState: "failed",
      failure:
        "the request for you in the Bot's browser ended before anyone answered it",
      stoppedAt: null,
    },
  },
  {
    what: "the person stopped it",
    job: {
      status: "failed",
      jobState: "stopped",
      failure: "you stopped it",
      stoppedAt: "2027-01-01T23:14:41.681Z",
    },
  },
  {
    what: "the person stopped it, from a server that says no job state",
    job: {
      status: "failed",
      failure: "you stopped it",
      stoppedAt: "2027-01-01T23:14:41.681Z",
    },
  },
  {
    what: "OpenBot stopped it at its limit",
    job: { status: "stopped", jobState: "stopped" },
  },
  {
    what: "it is done, for review",
    job: { status: "ready_for_review", jobState: "succeeded" },
  },
] as const)
  test(`a subthread whose job has ended (${ended.what}) has no driver bar: nothing says its Bot is driving, and there is no Take over and no Stop`, async () => {
    server = { driver: "bot", tookOver: false, run: 3 };
    jobs = [{ ...subthreadJob(), ...ended.job }];
    const view = draw();
    await view.findByRole("group", { name: "Message box" });
    expect(driverBar(view)).toBeNull();
    expect(view.queryByRole("button", { name: /Take over/ })).toBeNull();
    expect(view.queryByRole("button", { name: /^Stop / })).toBeNull();
    // Nothing was asked of the server: the job's state alone decides it.
    expect(asked).toEqual([]);
  });

/*
 * THE STAGING SUBTHREAD ITSELF, AS THE SERVER SERVES IT. Work the Bot was handed from the main chat
 * (no driver set by anyone, so the Bot drives it). The person took the Bot's computer while the job's
 * computer step was held, handed it back, the request ended, then they pressed Stop. The task list
 * says status failed with stoppedAt and job state stopped, with the line its job ended on ("Stopped,
 * as you asked."), which the thread never holds: it closes the subthread. The bar said "{Bot} is driving" with Take over, and the step the Stop cut off said
 * "interrupted", a word for a cut-off nobody chose. Now there is no bar, and that step says Stopped,
 * the job's own word; from an older server that says no job state, the same.
 */
const STOPPED_AT = "2027-01-01T23:14:41.681Z";
const CUT_OFF =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.";
const SEARCH = "mcp__parallel__web_search";
const FETCH = "mcp__parallel__web_fetch";

/** The subthread's thread as the server keeps it: the brief, the Bot's steps, its last words. */
function stagingThread(): Message[] {
  return [
    { id: "brief", role: "user", content: "Draft the pricing page." },
    {
      id: "steps",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "search",
          type: "function",
          function: {
            name: SEARCH,
            arguments: JSON.stringify({ objective: "competitor pricing" }),
          },
        },
        {
          id: "fetch",
          type: "function",
          function: {
            name: FETCH,
            arguments: JSON.stringify({
              urls: ["https://example.com/pricing"],
            }),
          },
        },
      ],
    },
    {
      id: "search-answer",
      role: "tool",
      toolCallId: "search",
      content: JSON.stringify({
        search_id: "search_1",
        results: [
          {
            url: "https://example.com/pricing",
            title: "Pricing",
            excerpts: ["Three plans."],
          },
        ],
      }),
    },
    { id: "fetch-answer", role: "tool", toolCallId: "fetch", content: CUT_OFF },
    // No message of the Stop's: its line is a notice the thread never holds, served on the task.
  ];
}

/** The line the job ended on, as the task serves it (`Task.ending`). */
const STOP_ENDING = {
  text: "Stopped, as you asked. It hadn't finished a step yet.",
  at: "2027-01-01T23:14:45.301Z",
};

for (const served of [
  {
    what: "as served now",
    job: {
      status: "failed",
      jobState: "stopped",
      failure: "You stopped it.",
      stoppedAt: STOPPED_AT,
      ending: STOP_ENDING,
    },
  },
  {
    what: "from an older server that says no job state",
    job: {
      status: "failed",
      failure: "You stopped it.",
      stoppedAt: STOPPED_AT,
      ending: STOP_ENDING,
    },
  },
] as const)
  test(`the job the person stopped on staging (${served.what}): no driver bar, and the step its Stop cut off says Stopped`, async () => {
    setSystemTime(new Date("2027-01-01T23:20:00.000Z"));
    server = { driver: "bot", tookOver: false, run: 3 };
    jobs = [{ ...subthreadJob(), ...served.job }];
    const view = draw(undefined, stagingThread());
    await view.findByText(
      "Stopped, as you asked. It hadn't finished a step yet.",
    );
    // The task list read, and what it says drawn.
    await waitFor(() => expect(listReads.length).toBeGreaterThan(0));
    await settleReactWork();
    // Opened, the run lists the step the Stop cut off.
    fireEvent.click(view.getByText("Searched the web"));
    const steps = within(await view.findByRole("list", { name: "Tool steps" }));
    // Everything at once, so a failure says all that is wrong: the bar, the box, and the step's word.
    expect({
      driverBar: driverBar(view) === null,
      messageBox: view.queryByRole("group", { name: "Message box" }) !== null,
      takeOver: view.queryByRole("button", { name: /Take over/ }) !== null,
      stop: view.queryByRole("button", { name: /^Stop / }) !== null,
      // Counted beside the line as stopped, and marked Stopped among the steps.
      besideTheLine: view.queryByText(/^1 (stopped|interrupted)$/)?.textContent,
      onTheStep: steps.queryByText(/^(Stopped|Interrupted)$/)?.textContent,
      saysInterrupted: view.queryAllByText(/interrupted/i).length > 0,
    }).toEqual({
      driverBar: true,
      messageBox: true,
      takeOver: false,
      stop: false,
      besideTheLine: "1 stopped",
      onTheStep: "Stopped",
      saysInterrupted: false,
    });
    expect(asked).toEqual([]);
  });

test("a cut-off nobody chose, in a subthread whose job is still at work, still says interrupted", async () => {
  setSystemTime(new Date("2027-01-01T23:20:00.000Z"));
  server = { driver: "bot", tookOver: false, run: 3 };
  jobs = [subthreadJob()];
  const view = draw(undefined, stagingThread());
  await view.findByRole("button", { name: "Take over" });
  expect(await view.findByText("1 interrupted")).toBeTruthy();
  expect(view.queryByText("1 stopped")).toBeNull();
});

/*
 * FOUND ON STAGING (1 Jan 2027): after Take over the subthread's work still read "Working". The server
 * had stopped the Bot's turn, but the tab kept the job as it last read it. Take over reads the jobs
 * again, so the work reads stopped by the person at once.
 */
test("Take over reads the job again: it no longer reads as working", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  jobs = [subthreadJob()];
  const view = draw();
  await view.findByRole("button", { name: "Stop Pricing page draft" });
  expect(listReads).toEqual([["working"]]);

  await userEvent
    .setup({ document })
    .click(await whenReady(view.getByRole("button", { name: "Take over" })));
  await view.findByRole("group", { name: "Message box" });
  await waitFor(() => expect(listReads.at(-1)).toEqual(["failed"]));
});

test("a subthread its Bot drives with no job listed there keeps Take over, and has no Stop", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  jobs = [];
  const view = draw();
  await view.findByRole("button", { name: "Take over" });
  await settleReactWork();
  expect(view.queryByRole("button", { name: /^Stop / })).toBeNull();
});

test("a take over another tab beat is refused in the server's words, and the subthread is read again", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  const view = draw();
  const takeOver = await view.findByRole("button", { name: "Take over" });
  // Another tab took it over and handed it back since this tab read it.
  server = { driver: "bot", tookOver: false, run: 5 };
  await userEvent.setup({ document }).click(await whenReady(takeOver));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Someone else changed who drives this subthread.",
  );
  // Read again: the next press names the run the server has now, and wins.
  await waitFor(() =>
    expect(
      queryClient.getQueryData<AgentChannel>(
        channelQueryOptions(SUBTHREAD).queryKey,
      )?.run,
    ).toBe(5),
  );
  await userEvent
    .setup({ document })
    .click(await whenReady(view.getByRole("button", { name: "Take over" })));
  await view.findByRole("group", { name: "Message box" });
  expect(asked.map((one) => one.body)).toEqual([
    { expectedRun: 3 },
    { expectedRun: 5 },
  ]);
});

/*
 * FOUND WIRING THE DESIGN'S HAND BACK RULES: the dialog took the queued count and the unsent draft as
 * inputs, and the conversation screen never passed them, so it let a hand back go with a message
 * still queued (the server then refused it) and never said the draft stays. These read the queue and
 * the draft from where the message box keeps them, as the screen does.
 */
test("Hand back waits while a message is queued, says the draft stays, then hands the subthread back with what to do next", async () => {
  server = { driver: "person", tookOver: true, run: 4 };
  signIn();
  queue(1);
  // Something typed in the subthread's box and not sent.
  putWordsInBox(conversationDraftKey(SUBTHREAD), "Also check the footer");
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: "Message options" }),
  );
  await user.click(
    await view.findByRole("menuitem", { name: /Hand back to Ledger/ }),
  );
  const dialog = await view.findByRole("dialog", {
    // The Bot and the work first (R60).
    name: "Hand back Pricing page draft to Ledger?",
  });
  expect(within(dialog).getByRole("alert")).toBeTruthy();
  expect(
    within(dialog)
      .getByRole("button", { name: "Hand back" })
      .hasAttribute("disabled"),
  ).toBe(true);
  // The design's "Preserve a personal unsent draft": what the person typed stays, and it says so.
  expect(dialog.textContent).toContain("Your draft stays here.");
  // Pressed anyway, through the form: nothing goes to the server while a message waits.
  await user.type(
    within(dialog).getByRole("textbox", { name: "Instructions (optional)" }),
    "{Enter}",
  );
  expect(asked).toEqual([]);

  // The queued message goes; now it can.
  act(() => queue(0));
  await waitFor(() =>
    expect(
      within(dialog)
        .getByRole("button", { name: "Hand back" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  await user.type(
    within(dialog).getByRole("textbox", { name: "Instructions (optional)" }),
    "  Send the draft.  ",
  );
  await user.click(within(dialog).getByRole("button", { name: "Hand back" }));
  await view.findByRole("button", { name: "Take over" });
  expect(asked).toEqual([
    {
      path: conversationPath(SUBTHREAD, "/hand-back"),
      body: { expectedRun: 4, note: "Send the draft." },
    },
  ]);
  expect(view.getByRole("status").textContent).toBe(
    "Ledger is driving this subthread.",
  );
  // Handing back sent nothing of the draft, and kept it.
  expect(hasUnsentDraft(conversationDraftKey(SUBTHREAD))).toBe(true);
});

/** The conversation screen with the real message box: its + carries the view's rows. */
function BoxScreen({
  channel,
  send,
}: {
  channel: AgentChannel;
  send: () => Promise<void>;
}) {
  const view = useMainChatView({
    channel,
    agent: NO_EVENTS,
    messages: [],
    bots: BOTS,
  });
  return (
    <div>
      {view.aboveComposer}
      <Composer
        channelId={SUBTHREAD}
        compact
        menuRows={view.composerMenuRows ?? []}
        onSubmit={send}
      />
    </div>
  );
}

function WithTheBox({ send }: { send: () => Promise<void> }) {
  const channel = useQuery(channelQueryOptions(SUBTHREAD)).data;
  return channel ? <BoxScreen channel={channel} send={send} /> : null;
}

/** Open Hand back from the box's +, and the dialog it opens. */
async function openHandBack(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
) {
  await user.click(
    await view.findByRole("button", { name: "Message options" }),
  );
  await user.click(
    await view.findByRole("menuitem", { name: /Hand back to Ledger/ }),
  );
  return view.findByRole("dialog", {
    name: "Hand back Pricing page draft to Ledger?",
  });
}

/*
 * The design: "While an outgoing item is queued, committed without a receipt or still uploading,
 * block Hand back with the precise reason." Driven through the real message box: a file put on it
 * whose upload hasn't landed, then a Send the server hasn't yet taken.
 */
test("Hand back waits for a file still uploading and a message still sending in the box, and says which", async () => {
  server = { driver: "person", tookOver: true, run: 4 };
  offerMainChats();
  let taken: (() => void) | undefined;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <WithTheBox
        send={() =>
          new Promise<void>((resolve) => {
            taken = resolve;
          })
        }
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await view.findByRole("button", { name: "Message options" });
  const form = view.container.querySelector("form") as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: {
      files: [new File(["hello"], "notes.txt", { type: "text/plain" })],
      items: [],
      types: ["Files"],
    },
  });
  await waitFor(() => expect(uploads).toHaveLength(1));

  // Uploading: said, and Hand back is off.
  let dialog = await openHandBack(view, user);
  const handBackButton = () =>
    within(dialog).getByRole("button", { name: "Hand back" });
  expect(within(dialog).getByRole("alert").textContent).toContain("uploading");
  expect(handBackButton().hasAttribute("disabled")).toBe(true);
  // The upload lands: nothing holds it now.
  act(() => {
    for (const land of uploads.splice(0)) land();
  });
  await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
  expect(handBackButton().hasAttribute("disabled")).toBe(false);
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

  // The file is sent, and the server hasn't taken it yet.
  await waitFor(() =>
    expect(
      (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.submit(form);
  await waitFor(() => expect(taken).toBeDefined());
  dialog = await openHandBack(view, user);
  expect(within(dialog).getByRole("alert").textContent).toContain("sending");
  expect(handBackButton().hasAttribute("disabled")).toBe(true);
  expect(asked).toEqual([]);

  // Taken: Hand back can go.
  act(() => taken?.());
  await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
  await user.click(handBackButton());
  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: /^Hand back / })).toBeNull(),
  );
  expect(asked.map((one) => one.path)).toEqual([
    conversationPath(SUBTHREAD, "/hand-back"),
  ]);
});

test("with nothing queued and nothing typed, Hand back can go at once and says nothing about a draft", async () => {
  server = { driver: "person", tookOver: true, run: 4 };
  const view = draw();
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: "Message options" }),
  );
  await user.click(
    await view.findByRole("menuitem", { name: /Hand back to Ledger/ }),
  );
  const dialog = await view.findByRole("dialog", {
    name: "Hand back Pricing page draft to Ledger?",
  });
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(dialog.textContent).not.toContain("Your draft stays here.");
  expect(
    within(dialog)
      .getByRole("button", { name: "Hand back" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

/*
 * R58: while the Bot drives, the bar stands in place of the box, so nothing gets round the lock; but a
 * written answer to one of its requests must still be possible. With a reply to a request open (the
 * dock's Write a reply), the box is that reply's, and the bar comes back when the reply closes. The
 * subthread stays the Bot's: nothing was taken over.
 */
test("a Bot-driven subthread gives the box to a written reply to its request, and locks it again after", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  const view = draw({ replying: true });
  await view.findByRole("group", { name: "Message box" });
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  // The reply closed: the lock is back, and nobody took anything over.
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <Subthread more={{ replying: false }} />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "Take over" });
  expect(view.queryByRole("group", { name: "Message box" })).toBeNull();
  expect(asked).toEqual([]);
});

/*
 * R60: Hand back names the Bot and the work first, and where the work waits at the Bot's computer it
 * says handing back leaves that alone. It decides nothing: only the hand-back goes to the server.
 */
test("Hand back names the work and the Bot, and leaves the computer as it is", async () => {
  server = { driver: "person", tookOver: true, run: 4 };
  const view = draw({ computerStep: true, waiting: { kind: "approval" } });
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: "Message options" }),
  );
  await user.click(
    await view.findByRole("menuitem", { name: /Hand back to Ledger/ }),
  );
  const dialog = await view.findByRole("dialog", {
    name: "Hand back Pricing page draft to Ledger?",
  });
  expect(dialog.textContent).toContain(
    "This hands back the subthread only. Computer control stays the same.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Hand back" }));
  // The Bot drives again; with its approval still waiting, the bar's button names the subthread.
  await view.findByRole("button", { name: /^Take over/ });
  expect(asked.map((one) => one.path)).toEqual([
    conversationPath(SUBTHREAD, "/hand-back"),
  ]);
});
