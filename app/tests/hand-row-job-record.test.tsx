import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { HandRow } from "@/components/tasks/hand-row";
import { cardState } from "@/components/tasks/task-thread";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A JOB'S ROW SAYS WHERE THE JOB STANDS, AND WHAT IT WAS HANDED OUT TO ACHIEVE WITHIN WHICH LIMIT.
 *
 * The server now says a task's job state (`jobState`), which run of it this is (`runNumber`), and the
 * success record it was handed out with (`successRecord`: the result, and the limit OpenBot holds it
 * to). The new design's row under the reply reads them: a task the person stopped reads Stopped by
 * its job state, and a job with a limit is labelled Draft only or Read only. The design draws no run
 * number, so a later run reads as the job. An older server sends none of them, and its row reads
 * exactly as it did.
 *
 * The row is the app's own (`HandRow`), reading its task through the generated client from a server
 * faked at the HTTP boundary only, in the API's shapes. What it says is read where a screen reader
 * reads it: the link's accessible description, which carries the same lines as the hint a pointer
 * opens.
 */

const AT = "2026-12-31T10:00:00.000Z";

/** A finished task of Growth Analyst's that Sales did, as a server before the job record sends it. */
const OLDER_SERVER_TASK = {
  id: "task-renewals",
  botId: "growth-analyst",
  conversationId: "c-renewals",
  threadId: "t-renewals",
  title: "Renewals due this quarter",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "c-main",
  agent: { id: "sales", name: "Sales" },
  status: "ready_for_review",
  stopReason: null,
  failure: null as string | null,
  failedAt: null as string | null,
  stoppedAt: null as string | null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: AT,
  next: null,
  resolvedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

let task: Record<string, unknown> = { ...OLDER_SERVER_TASK };

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/tasks/:id", () =>
    HttpResponse.json({ task }),
  ),
  http.get("*/api/v2/organizations/:organizationId/bots", () =>
    HttpResponse.json({
      bots: [
        { id: "growth-analyst", name: "Growth Analyst" },
        { id: "sales", name: "Sales" },
      ],
      nextCursor: null,
    }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  task = { ...OLDER_SERVER_TASK };
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw(children: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <>{children}</> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** The row, once its task and both Bots are read: its state, and what it says to a screen reader. */
async function row() {
  const view = draw(
    <HandRow
      channelId="c-renewals"
      taskId="task-renewals"
      title="Renewals due this quarter"
    />,
  );
  // Its name is the title, read first, and what its description says after it.
  const link = await view.findByRole("link", {
    name: /^Renewals due this quarter/,
  });
  const said = () =>
    document.getElementById(link.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? "";
  await waitFor(() => expect(said()).toStartWith("Growth Analyst and Sales"));
  const slot = view.container.querySelector("[data-slot=hand-row]");
  return {
    link,
    said: said(),
    state: slot?.getAttribute("data-state"),
    // The limit the row shows beside its title, in sight, not only in its hint.
    shown:
      slot?.querySelector("[data-slot=hand-row-limit]")?.textContent ?? null,
  };
}

test("an older server's task reads exactly as it did: who, and where it stands", async () => {
  const drawn = await row();
  expect(drawn.state).toBe("done");
  expect(drawn.said).toBe("Growth Analyst and Sales · Done");
  expect(drawn.shown).toBeNull();
  expect(drawn.link.getAttribute("href")).toBe("/channel/c-renewals");
});

test("a task the person stopped reads Stopped by its job state", async () => {
  task = {
    ...OLDER_SERVER_TASK,
    status: "failed",
    failure: "you stopped it",
    failedAt: AT,
    stoppedAt: AT,
    jobState: "stopped",
  };
  const drawn = await row();
  expect(drawn.state).toBe("stopped");
  expect(drawn.said).toBe("Growth Analyst and Sales · Stopped");
});

/*
 * FOUND ON STAGING (1.5, build 347): under the reply that handed them out, the rows of three jobs
 * "Stop everything" had stopped went quiet, but said nothing in sight: "Draft the launch blog post
 * Draft only", with no Stopped. Every ended job's row says how it ended beside its title, by the one
 * rule (`jobEnded`), the way the design marks a step that ended ("Stopped" beside it in a computer's
 * history); a job under way says nothing there.
 */
test("a row of a job that has ended says how it ended, in sight, beside its title; one under way says nothing there", async () => {
  const ends = [
    [
      {
        status: "failed",
        failure: "you stopped it",
        failedAt: AT,
        stoppedAt: AT,
        jobState: "stopped",
      },
      "stopped",
      "Stopped",
    ],
    // From an older server that says no job state: the same.
    [
      {
        status: "failed",
        failure: "you stopped it",
        failedAt: AT,
        stoppedAt: AT,
      },
      "stopped",
      "Stopped",
    ],
    [
      {
        status: "failed",
        failure: "Gmail refused",
        failedAt: AT,
        jobState: "failed",
      },
      "failed",
      "Couldn't finish",
    ],
    [{ status: "ready_for_review", jobState: "succeeded" }, "done", "Done"],
    [{ status: "working", jobState: "at_work" }, null, null],
  ] as const;
  for (const [job, end, word] of ends) {
    task = { ...OLDER_SERVER_TASK, ...job };
    const view = draw(
      <HandRow
        channelId="c-renewals"
        citation
        taskId="task-renewals"
        title="Renewals due this quarter"
      />,
    );
    await view.findByRole("link", { name: /^Renewals due this quarter/ });
    const slot = () => view.container.querySelector("[data-slot=hand-row]");
    await waitFor(() =>
      expect({
        end: slot()?.getAttribute("data-job-ended") ?? null,
        // The word is what's under test: it is the state, said in sight.
        word:
          slot()?.querySelector("[data-slot=hand-row-ended]")?.textContent ??
          null,
      }).toEqual({ end, word }),
    );
    cleanup();
  }
});

test("a later run of the job reads as the job: the design draws no run number", async () => {
  task = { ...OLDER_SERVER_TASK, jobState: "succeeded", runNumber: 2 };
  const second = await row();
  expect(second.said).toBe("Growth Analyst and Sales · Done");
});

test("a job's limit is labelled, Draft only or Read only, with its goal and without one; no limit, the goal alone", async () => {
  const record = {
    recordedAt: AT,
    result: "A list of renewals due this quarter, with the largest first",
    source: "Salesforce",
  };
  task = {
    ...OLDER_SERVER_TASK,
    jobState: "succeeded",
    successRecord: { ...record, limit: "draft_only" },
  };
  const draft = await row();
  expect(draft.said).toBe(
    `Growth Analyst and Sales · Done · Goal: ${record.result} · Draft only`,
  );
  expect(draft.shown).toBe("Draft only");
  // Seen on the row, said once: the link's name stays its title.
  expect(draft.link.getAttribute("aria-describedby")).toBeTruthy();
  expect(
    draft.link
      .querySelector("[data-slot=hand-row-limit]")
      ?.getAttribute("aria-hidden"),
  ).toBe("true");
  cleanup();
  task = {
    ...OLDER_SERVER_TASK,
    jobState: "succeeded",
    successRecord: { ...record, result: " ", limit: "read_only" },
  };
  const readOnly = await row();
  expect(readOnly.said).toBe("Growth Analyst and Sales · Done · Read only");
  expect(readOnly.shown).toBe("Read only");
  cleanup();
  // A limit a newer server added, and no limit at all, add nothing after the goal.
  for (const limit of ["none", "ask_first"]) {
    task = {
      ...OLDER_SERVER_TASK,
      jobState: "succeeded",
      successRecord: { ...record, limit },
    };
    const plain = await row();
    expect(plain.said).toBe(
      `Growth Analyst and Sales · Done · Goal: ${record.result}`,
    );
    expect(plain.shown).toBeNull();
    cleanup();
  }
});

test("the job state is read first where the server says one this app knows, and the status otherwise", () => {
  // The person's stop: stopped. OpenBot's stop at a limit: stopped short, waiting on a reply.
  expect(
    cardState({ status: "failed", stoppedAt: AT, jobState: "stopped" }),
  ).toBe("stopped");
  expect(cardState({ status: "stopped", jobState: "stopped" })).toBe(
    "stopped_short",
  );
  // A job that couldn't finish, and one that is waiting for the person or at work.
  expect(cardState({ status: "failed", jobState: "failed" })).toBe("failed");
  expect(
    cardState({ status: "needs_input", jobState: "waiting_for_you" }),
  ).toBe("needs");
  expect(cardState({ status: "working", jobState: "accepted" })).toBe(
    "working",
  );
  // A state a newer server added says nothing: the status is read, as on an older server.
  expect(
    cardState({ status: "failed", stoppedAt: AT, jobState: "handed_back" }),
  ).toBe("stopped");
  expect(cardState({ status: "ready_for_review" })).toBe("done");
});
