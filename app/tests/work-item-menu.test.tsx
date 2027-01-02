import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { taskReportMessageId } from "@openbot/shared/orchestration";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { WorkItemMenu } from "@/components/tasks/work-item-menu";
import { ConversationProvider } from "@/lib/copilot/conversation";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { useWorkDockValue, waitingSaid } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";
import {
  apiRequest,
  apiSubthread,
  apiTask,
  BOT,
  MAIN,
  QUESTION,
  SUBTHREAD,
  TASK,
  TITLE,
} from "./work-item.data";

/**
 * A WORK ITEM IN A BOT'S MAIN CHAT, AND THE QUESTION IT WAITS ON.
 *
 * - The question draws once: in the dock. The line the task posts when it needs the person ("Needs
 *   your input · Waiting for your answer: …") draws nothing where the dock is in charge, so the chat
 *   never repeats what the dock asks (the staging walk found it twice).
 * - The work item's menu offers what the design's does (Review request, Write a reply, Later, Take
 *   over, the way into its subthread, Stop), and each row that changes something calls the server
 *   once, through the client generated from the API description.
 *
 * Everything below the network is real: the dock, the transcript, the menu, the query cache and the
 * router. The server is faked at the HTTP boundary, answering as the API says it does.
 */
let run = 6;
let later: { at: string } | null = null;
/** What the work waits on: its question, or an approval of an action it wants to take. */
let waitsOn: "question" | "approval" = "question";
/** Stopped by the person: the task reads so from then on. */
let stopped = false;
const asked: { method: string; path: string; body: unknown }[] = [];

const request = () =>
  waitsOn === "question"
    ? apiRequest(later)
    : {
        ...apiRequest(later),
        kind: "approval",
        subject: "Send the doors time to Sam",
        message: "Sending something to other people asks you first.",
        allowedDecisions: ["allow_once", "allow_conversation", "deny"],
        source: { kind: "approval", id: "q-doors" },
      };
const subthread = () => apiSubthread(run);
const task = apiTask;

const ORG = "*/api/v2/organizations/:organizationId";
const record = async (req: Request) => {
  const url = new URL(req.url);
  const text = await req.clone().text();
  asked.push({
    method: req.method,
    path: url.pathname,
    body: text ? JSON.parse(text) : null,
  });
};
const server = setupServer(
  http.get(`${ORG}/people/me/requests`, () =>
    HttpResponse.json({
      requests: [request()],
      counts: { open: 1, later: later ? 1 : 0 },
      nextCursor: null,
    }),
  ),
  http.put(`${ORG}/people/me/requests/:id/later`, async ({ request: req }) => {
    await record(req);
    later = { at: "2026-12-31T10:06:00.000Z" };
    return HttpResponse.json(request());
  }),
  http.get(`${ORG}/conversations/:id`, () =>
    HttpResponse.json({ conversation: subthread() }),
  ),
  http.post(`${ORG}/conversations/:id/take-over`, async ({ request: req }) => {
    await record(req);
    run += 1;
    return HttpResponse.json({
      conversationId: SUBTHREAD,
      driver: "person",
      tookOver: true,
      run,
    });
  }),
  http.get(`${ORG}/tasks/:id`, () =>
    HttpResponse.json({ task: task(stopped ? "failed" : "needs_input") }),
  ),
  http.post(`${ORG}/tasks/:id/stop`, async ({ request: req }) => {
    await record(req);
    stopped = true;
    return HttpResponse.json({ task: task("failed") });
  }),
  http.get(`${ORG}/bots`, () =>
    HttpResponse.json({
      bots: [{ id: BOT, name: "General Assistant" }],
      nextCursor: null,
    }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  run = 6;
  later = null;
  waitsOn = "question";
  stopped = false;
  asked.length = 0;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The main chat as the conversation screen draws it: its transcript, the work's link, the dock. */
const MESSAGES = [
  { id: "ack", role: "assistant", content: "I've started that as a task." },
  {
    id: taskReportMessageId("needs", TASK, "run-1"),
    role: "assistant",
    content: `Waiting for your answer: ${QUESTION}`,
  },
] as Message[];

function MainChat({ dockOn }: { dockOn: boolean }) {
  const dock = useRequestDock({
    conversationId: MAIN,
    botId: BOT,
    botName: "General Assistant",
    savedFinishOf: () => null,
    active: true,
    allWork: true,
    onReplyMessage: async () => undefined,
  });
  // As the conversation screen hands it on (channel-chat.tsx): null while the dock is off.
  const workDock = useWorkDockValue(dock);
  return (
    <ConversationProvider ask={null} workDock={workDock}>
      <section aria-label="Transcript">
        <ChatTranscript messages={MESSAGES} />
        <WorkItemMenu channelId={SUBTHREAD} taskId={TASK} title={TITLE} />
      </section>
      <section aria-label="Dock">{dockOn ? dock.dock : null}</section>
    </ConversationProvider>
  );
}

function Opened() {
  const { channelId } = useParams({ strict: false });
  return <p>Opened {channelId}</p>;
}

function draw(dockOn = true) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), dockOn);
  queryClient.setQueryData(requestKeys.served(organization), dockOn);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
  const root = createRootRoute({ component: Outlet });
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: () => <MainChat dockOn={dockOn} />,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: Opened,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const countOf = (method: string, tail: string) =>
  asked.filter((one) => one.method === method && one.path.endsWith(tail))
    .length;

test("a question a Bot's work waits on draws once, in the dock, and never again in the chat", async () => {
  const view = draw(true);
  const dock = await view.findByRole("region", { name: "Dock" });
  const transcript = await view.findByRole("region", { name: "Transcript" });
  await within(dock).findByRole("heading", { name: QUESTION });
  await within(transcript).findByText("I've started that as a task.");
  // The task's "needs you" line draws nothing: the dock asks, the chat doesn't repeat it.
  const words = new RegExp(QUESTION.slice(0, 20));
  expect(within(transcript).queryAllByText(words)).toEqual([]);
  expect(within(dock).getAllByRole("heading", { name: QUESTION }).length).toBe(
    1,
  );
  expect(
    transcript.querySelector('[data-slot="task-report"][data-kind="needs"]'),
  ).toBeNull();
  // A line that waits (a group's) says only that it waits, where the dock holds the question.
  expect(waitingSaid(QUESTION, true)).not.toContain(QUESTION);
  expect(waitingSaid(QUESTION, false)).toBe(QUESTION);
});

test("where the dock is off, the chat still draws what the work waits on, as it always did", async () => {
  const view = draw(false);
  const transcript = await view.findByRole("region", { name: "Transcript" });
  await waitFor(() =>
    expect(
      transcript.querySelector('[data-slot="task-report"][data-kind="needs"]'),
    ).not.toBeNull(),
  );
});

test("a work item's menu offers the design's rows, and each one that acts calls the server once", async () => {
  const view = draw(true);
  const user = userEvent.setup({ document });
  const dock = await view.findByRole("region", { name: "Dock" });
  await within(dock).findByRole("heading", { name: QUESTION });
  const manage = view.getByRole("button", { name: `Manage ${TITLE}` });

  const openMenu = async () => {
    // The last one has closed first: a press lands on the menu now open, never on one going away.
    await waitFor(() => expect(view.queryByRole("menu")).toBeNull());
    await user.click(manage);
    return view.findByRole("menu");
  };

  // The design's rows, in its order: Take over once who drives the subthread has been read.
  let menu = await openMenu();
  await within(menu).findByRole("menuitem", { name: "Take over" });
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((row) => row.textContent?.trim()),
  ).toEqual([
    "Review request",
    "Write a reply",
    "Later",
    "Take over",
    "Open subthread",
    "Stop",
  ]);

  // Review request brings the question forward in the dock: its title takes the focus. No write.
  await user.click(
    within(menu).getByRole("menuitem", { name: "Review request" }),
  );
  await waitFor(() =>
    expect(document.activeElement?.id).toBe("request-title-q-doors"),
  );
  expect(asked).toEqual([]);

  // Later saves it for later at the version shown: once.
  menu = await openMenu();
  await user.click(within(menu).getByRole("menuitem", { name: "Later" }));
  await waitFor(() =>
    expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual([
      "PUT /api/v2/organizations/default/people/me/requests/q-doors/later",
    ]),
  );
  expect(asked.at(-1)?.body).toEqual({ version: 1 });
  // Saved for later, the menu no longer offers it.
  menu = await openMenu();
  await waitFor(() =>
    expect(within(menu).queryByRole("menuitem", { name: "Later" })).toBeNull(),
  );

  // Take over takes the subthread over at the run as read, then opens it: once. (Stop has its own
  // test below: once stopped, the work is over, and its menu offers neither Take over nor Stop.)
  await user.click(
    await within(menu).findByRole("menuitem", { name: "Take over" }),
  );
  await view.findByText(`Opened ${SUBTHREAD}`);
  expect(countOf("POST", `/conversations/${SUBTHREAD}/take-over`)).toBe(1);
  expect(asked.at(-1)?.body).toEqual({ expectedRun: 6 });
  // Nothing was asked twice.
  expect(asked.length).toBe(2);
});

/*
 * FOUND ON STAGING (1 Jan 2027): work that waited on an approval could not be stopped from where it
 * started. Its menu had no Stop, and the server said canStop false, so the person's only way out was
 * to deny, which is a different answer and leaves the work running. As Claude Code stops a subagent
 * from its own row at any stage, the work's Stop is offered while it is open, an approval waiting
 * included, in sight on its line and on its menu, and the stop withdraws the approval unrun.
 */
test("work that waits on an approval is still stopped from its line, in one press, and from its menu", async () => {
  waitsOn = "approval";
  const view = draw(true);
  const user = userEvent.setup({ document });
  const dock = await view.findByRole("region", { name: "Dock" });
  await within(dock).findByRole("heading", {
    name: "Send the doors time to Sam",
  });

  const manage = view.getByRole("button", { name: `Manage ${TITLE}` });
  await user.click(manage);
  const menu = await view.findByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: "Stop" })).toBeTruthy();
  // Under way, its Bot drives the subthread: Take over, once who drives it has been read.
  await within(menu).findByRole("menuitem", { name: "Take over" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("menu")).toBeNull());

  await user.click(await view.findByRole("button", { name: `Stop ${TITLE}` }));
  await waitFor(() => expect(countOf("POST", `/tasks/${TASK}/stop`)).toBe(1));
  // Stopped: its line offers Stop no more, and nothing else was asked.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: `Stop ${TITLE}` })).toBeNull(),
  );
  expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual([
    `POST /api/v2/organizations/default/tasks/${TASK}/stop`,
  ]);
});

/*
 * FOUND ON STAGING (1.5, 2 Jan 2027): a job the person stopped still offered Take over, as if its Bot
 * were driving it. Stopped, it is over: its menu keeps the way into its subthread, and offers neither
 * Take over nor Stop.
 */
test("work the person stopped offers neither Take over nor Stop from its menu", async () => {
  const view = draw(true);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: `Manage ${TITLE}` }),
  );
  let menu = await view.findByRole("menu");
  // Who drives the subthread is read, and the Bot drives it.
  await within(menu).findByRole("menuitem", { name: "Take over" });
  await user.click(within(menu).getByRole("menuitem", { name: "Stop" }));
  await waitFor(() => expect(countOf("POST", `/tasks/${TASK}/stop`)).toBe(1));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: `Stop ${TITLE}` })).toBeNull(),
  );

  await waitFor(() => expect(view.queryByRole("menu")).toBeNull());
  await user.click(view.getByRole("button", { name: `Manage ${TITLE}` }));
  menu = await view.findByRole("menu");
  await within(menu).findByRole("menuitem", { name: "Open subthread" });
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((row) => row.textContent?.trim()),
  ).not.toContain("Take over");
  expect(within(menu).queryByRole("menuitem", { name: "Stop" })).toBeNull();
  expect(countOf("POST", `/conversations/${SUBTHREAD}/take-over`)).toBe(0);
});
