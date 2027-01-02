import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  TASK_REFUSAL_WORDS,
  taskRefusalWords,
} from "@openbot/shared/audit-words";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import {
  DID_NOT_HAPPEN_EVENT_TYPES,
  outcomeOf,
  REFUSED_EVENT_TYPES,
} from "@/lib/audit/outcome";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  OTHER_BOT,
  SEND_REFUSED_REASON,
  WORK_BOT,
  WORK_ROWS,
} from "./bot-work-audit-rows";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/*
 * "Nothing leaves no trace": a Bot starting, telling and stopping a task, a file it pulled and never
 * sent, a subtask that never finished, and a hop a routine started each left no row, or a row that
 * lost where its chain began. Now each is on Activity in words, with how it ended, and the ones that
 * didn't happen are drawn as such, never as Allowed.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

async function renderAdmin(events = WORK_ROWS) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  seedAuditPage(queryClient, "", { events });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: WORK_BOT, name: "Notes" },
    { id: OTHER_BOT, name: "Research" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText("Decision");
  return view;
}

/** Each row's What, its Bot, and its Decision with the lines under it, as drawn. */
function drawn(container: HTMLElement) {
  return [...container.querySelectorAll("tbody tr")].map((tr) => ({
    what: tr.querySelector("[data-column=what]")?.children[0]?.textContent,
    bot: tr.querySelector("[data-column=bot]")?.children[0]?.textContent,
    decision: [
      ...(tr.querySelector("[data-column=decision]")?.children ?? []),
    ].map((line) => line.textContent),
  }));
}

test("a file never sent is a refusal or a failure, a refused task action is a refusal, and a subtask that never finished did not happen", () => {
  const refusals = [
    "file.send_refused",
    "task.delegate_refused",
    "task.follow_up_refused",
    "task.stop_refused",
  ];
  for (const type of refusals) expect(outcomeOf(type)).toBe("refused");
  expect(REFUSED_EVENT_TYPES as readonly string[]).toEqual(
    expect.arrayContaining(refusals),
  );
  expect(outcomeOf("file.send_failed")).toBe("did-not-happen");
  expect(outcomeOf("agent.subagent_failed")).toBe("did-not-happen");
  expect(DID_NOT_HAPPEN_EVENT_TYPES as readonly string[]).toEqual(
    expect.arrayContaining(["file.send_failed", "agent.subagent_failed"]),
  );
});

/*
 * A subtask its turn's stop ended is written as `agent.subagent_failed` with reason "stopped". Its row
 * in the conversation says Stopped, so Activity says the same, never "Didn't finish". A real failure
 * keeps "Didn't finish" and its reason.
 */
test("Activity says a subtask its turn's stop ended was stopped, and keeps Didn't finish for a real failure", async () => {
  const failed = WORK_ROWS.find((row) => row.id === "subtask-failed");
  if (!failed) throw new Error("the fixture's failed subtask is gone");
  const view = await renderAdmin([
    {
      ...failed,
      id: "subtask-stopped",
      payload: { ...failed.payload, reason: "stopped" },
    },
    failed,
  ]);
  const rows = drawn(view.container);
  expect(rows[0]?.decision).toEqual([
    "Stopped",
    "The turn it was working for was stopped.",
  ]);
  expect(rows[1]?.decision[0]).toBe("Didn't finish");
});

test("every reason a task action is refused has words for people, and none reads as a code or as text for the model", () => {
  const codes = [
    "missing_brief",
    "missing_message",
    "missing_task",
    "cap_reached",
    "cannot_follow_up",
    "no_tasks",
    "no_match",
    "unknown_agent",
    "several_match",
    "words_fit_other",
    "already_over",
    "tag_unclear",
    "reply_target",
    "not_a_question",
  ];
  for (const code of codes) {
    const words = taskRefusalWords(code);
    expect(words).toBeString();
    expect(words).toMatch(/^[A-Z].*\.$/);
    expect(words).not.toMatch(/_|taskId|Call again|Refused/);
  }
  // A code with no words gives no line, never the code.
  expect(taskRefusalWords("something_new")).toBeUndefined();
  expect(Object.keys(TASK_REFUSAL_WORDS).sort()).toEqual([...codes].sort());
});

test("Activity draws a Bot's task actions, a file it couldn't send, a subtask, and a hop with where its chain began", async () => {
  const view = await renderAdmin();
  expect(drawn(view.container)).toEqual([
    {
      what: "Stop a task",
      bot: "Notes",
      decision: ["Refused", "No task in this conversation matched."],
    },
    {
      what: "Start a task",
      bot: "Notes",
      decision: [
        "Refused",
        "The Bot had already started as many tasks as one reply can.",
      ],
    },
    { what: "Stop a task", bot: "Notes", decision: ["Task stopped"] },
    { what: "Tell a task more", bot: "Notes", decision: ["Sent to the task"] },
    { what: "Start a task", bot: "Notes", decision: ["Task started"] },
    {
      what: "Send a file",
      bot: "Notes",
      decision: ["Not sent", SEND_REFUSED_REASON],
    },
    {
      what: "Send a file",
      bot: "Notes",
      decision: [
        "Couldn't send it",
        "Couldn't send q3.csv. Try again in a moment.",
      ],
    },
    {
      what: "Do a subtask",
      bot: "Notes",
      decision: [
        "Didn't finish",
        "Your model provider turned down the request. Try again, or ask an admin if it keeps happening.",
      ],
    },
    { what: "Start a subtask", bot: "Notes", decision: ["Started"] },
    {
      what: "Hand work to another Bot",
      bot: "Notes",
      decision: ["Allowed"],
    },
  ]);
  expect(view.container.textContent).toContain(
    "Handed on by Notes, started by a routine",
  );
  // Which task, by its card's title, and which subtask, by the work it was given.
  expect(view.container.textContent?.match(/Check the venue/g)?.length).toBe(3);
  // A refused action with no task found names what the Bot called it.
  expect(view.container.textContent).toContain("the moon landing");
  expect(view.container.textContent).toContain("Check the weather");
  // Nothing written for the model, and no reason's code, reaches the page.
  expect(view.container.textContent).not.toMatch(
    /Call again|taskId|no_match|cap_reached/,
  );
  expect(
    view.container.textContent?.match(/Read the broken ledger/g)?.length,
  ).toBe(2);
  // No stored name reaches the page.
  expect(view.container.textContent).not.toMatch(
    /task\.delegated|file\.send|subagent_/,
  );
});
