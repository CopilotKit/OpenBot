import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  shapedReportOnce,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { useState } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { REPLY_TOOLS_SHOWN } from "@/components/channels/message-tools";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  apiTask,
  CORRECTED_WORDS,
  DONE,
  FAILED,
  handedOut,
  history,
  JOBS,
  type Job,
  OUTCOME_ID,
  OUTCOME_WORDS,
  PARTIAL,
  RECEIVED_WORDS,
  STOPPED,
} from "./job-reports.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A JOB'S REPORT IN A BOT'S MAIN CHAT, IN THE NEW DESIGN.
 *
 * Each job's result or failure is a reply of its own, in the incoming bubble like any other reply,
 * with the finished job's Inspect work among the reply's tools (the design's quiet Subthread action),
 * shown as the other tools are: under the pointer, for the keyboard, after a tap. Once the job
 * succeeded its link under the Bot's acknowledgement goes ("After success remove the persistent work
 * link"); it stays while the job failed or was stopped. A Stop is one reply drawn as the Stop receipt:
 * its receipt until what stopped is said, then only that; a result with work held back is marked partial.
 * Everything is read from the message and the job's record, so a fresh draw from history (a reload)
 * draws the same, and a Stop's outcome corrected in place redraws.
 *
 * Everything below the network is real: the transcript, the Bot's `delegate` renderer, the query
 * cache and the router. The server is faked at the HTTP boundary, answering as the API does.
 * The sizes a finger gets (44px) are measured in a real browser: job-reports-browser.test.tsx.
 */

const ORG = "*/api/v2/organizations/:organizationId";
const server = setupServer(
  http.get(`${ORG}/tasks/:id`, ({ params }) => {
    const job = JOBS.find((one) => one.id === params.id);
    return job
      ? HttpResponse.json({ task: apiTask(job) })
      : HttpResponse.json(
          { title: "Not found.", status: 404, code: "NOT_FOUND" },
          { status: 404 },
        );
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  setCurrentOrganization("default");
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  delete document.documentElement.dataset.redesign;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw(messages: Message[], { redesign = true, mainChat = true } = {}) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), redesign);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
  } satisfies DeploymentCapabilities);
  if (redesign) document.documentElement.dataset.redesign = "";
  let setMessages: (next: Message[]) => void = () => {};
  function Live() {
    const [shown, set] = useState(messages);
    setMessages = set;
    return (
      <ChatTranscript
        mainChat={mainChat}
        messages={shown}
        restoring={false}
        threadId="t"
      />
    );
  }
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: Live }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <OrchestrationTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { view, update: (next: Message[]) => act(() => setMessages(next)) };
}

/** What the page draws for the jobs, read from roles, names, states and addresses. */
function drawn() {
  const reports = [...document.querySelectorAll("[data-slot=task-report]")];
  return {
    reports: reports.map((report) => {
      const inspect = report.querySelector("a[data-slot=quiet-thread]");
      const tray = inspect?.closest("[data-reply-actions]");
      return {
        task: report.getAttribute("data-task-id"),
        kind: report.getAttribute("data-kind"),
        shape: report.getAttribute("data-shape"),
        inBubble: report.querySelector("[data-reply-bubble]") !== null,
        receipt:
          report
            .querySelector("[data-slot=stop-receipt]")
            ?.getAttribute("data-state") ?? null,
        inspect: inspect?.getAttribute("aria-label") ?? null,
        href: inspect?.getAttribute("href") ?? null,
        // First among the reply's tools, as the design's finished source joins them.
        first: tray?.firstElementChild === inspect,
      };
    }),
    rows: [...document.querySelectorAll("[data-slot=hand-row]")].map((row) => ({
      title: row.getAttribute("data-title"),
      state: row.getAttribute("data-state"),
    })),
  };
}

const EXPECTED = {
  reports: [
    {
      task: DONE.id,
      kind: "result",
      shape: null,
      inBubble: true,
      receipt: null,
      inspect: `Subthread: Inspect work: ${DONE.title}`,
      href: `/channel/${DONE.thread}`,
      first: true,
    },
    {
      task: FAILED.id,
      kind: "failed",
      shape: null,
      inBubble: true,
      receipt: null,
      inspect: `Subthread: Inspect work: ${FAILED.title}`,
      href: `/channel/${FAILED.thread}`,
      first: true,
    },
    // A Stop is one reply: its outcome, in place of its receipt.
    {
      task: STOPPED.id,
      kind: "failed",
      shape: "stop",
      inBubble: true,
      receipt: "outcome",
      inspect: `Subthread: Inspect work: ${STOPPED.title}`,
      href: `/channel/${STOPPED.thread}`,
      first: true,
    },
    {
      task: PARTIAL.id,
      kind: "result",
      shape: "partial",
      inBubble: true,
      receipt: null,
      inspect: `Subthread: Inspect work: ${PARTIAL.title}`,
      href: `/channel/${PARTIAL.thread}`,
      first: true,
    },
  ],
  // The succeeded jobs' links are gone; the failed and stopped ones stay.
  rows: [
    { title: FAILED.title, state: "failed" },
    { title: STOPPED.title, state: "stopped" },
  ],
};

/** Once every job has been read: each report's Inspect work and each link's settled state. */
async function settled() {
  await waitFor(
    () => {
      const now = drawn();
      // Compared whole, so a failure shows how far the page got.
      expect({
        inspect: now.reports.map((report) => report.inspect),
        rows: now.rows,
      }).toEqual({
        inspect: EXPECTED.reports.map((report) => report.inspect),
        rows: EXPECTED.rows,
      });
    },
    { timeout: SETTLE_MS },
  );
}

/** Long enough for the jobs' reads on a busy machine; the tests' own limit is above it. */
const SETTLE_MS = 15_000;
const TEST_MS = 30_000;

describe("a job's report in the new design", () => {
  test(
    "each report is a reply in its bubble, with Inspect work first in its tools; a succeeded job's link goes, a failed or stopped one's stays",
    async () => {
      draw(history());
      await settled();
      expect(drawn()).toEqual(EXPECTED);
    },
    TEST_MS,
  );

  test(
    "reports in a subthread retain their receipts and tools without bubbles",
    async () => {
      draw(history(), { mainChat: false });
      await settled();
      expect(drawn()).toEqual({
        ...EXPECTED,
        reports: EXPECTED.reports.map((report) => ({
          ...report,
          inBubble: false,
        })),
      });
    },
    TEST_MS,
  );

  test(
    "Inspect work is shown as the reply's other tools are: under the pointer, after a tap, and reached by the keyboard",
    async () => {
      const { view } = draw(history());
      await settled();
      const inspect = await view.findByRole("link", {
        name: `Subthread: Inspect work: ${DONE.title}`,
      });
      const tray = inspect.closest("[data-reply-actions]");
      if (!(tray instanceof HTMLElement)) throw new Error("no tray");
      // The tray the reply's Copy, Quote and More live in, with their show and hide.
      expect(
        tray.querySelector("button[aria-label='Copy reply']"),
      ).not.toBeNull();
      for (const shown of REPLY_TOOLS_SHOWN.split(" "))
        expect(tray.classList.contains(shown)).toBe(true);
      // Reachable: in the tab order, not hidden from the keyboard or a screen reader.
      expect(tray.hasAttribute("inert")).toBe(false);
      expect(tray.getAttribute("aria-hidden")).toBeNull();
      expect(inspect.tabIndex).toBeGreaterThanOrEqual(0);
      act(() => inspect.focus());
      expect(document.activeElement).toBe(inspect);
      // Its visible name to a finger, and the glyph it shows beside the bubble.
      const shown =
        inspect.querySelector("[data-slot=quiet-thread-label]")?.textContent ??
        "";
      expect(shown).toBe("Subthread");
      // Label in name (WCAG 2.5.3): what a finger sees on it starts the name it is read by, and the
      // tooltip beside the bubble is in that name too.
      expect(inspect.getAttribute("aria-label")?.startsWith(shown)).toBe(true);
      expect(inspect.getAttribute("aria-label")).toContain(
        inspect.getAttribute("title") ?? "no tooltip",
      );
      expect(inspect.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
    },
    TEST_MS,
  );

  /*
   * A STOP IS ONE MESSAGE (the design's R12 and R88). Its receipt is drawn at once, and once the
   * outcome is said it takes the receipt's place: one reply for the job's Stop, live and on a reload.
   * Until 1 Jan 2027 the two were drawn one under the other.
   */
  test(
    "a Stop is one reply named by its job: its receipt until the outcome lands, then only the outcome",
    async () => {
      const { view, update } = draw(history(null));
      const received = await view.findAllByRole("group", {
        name: STOPPED.title,
      });
      expect(
        received.map((receipt) => receipt.getAttribute("data-state")),
      ).toEqual(["received"]);
      expect(view.getByText(RECEIVED_WORDS)).not.toBeNull();

      update(history());
      await view.findByText(OUTCOME_WORDS);
      const receipts = await view.findAllByRole("group", {
        name: STOPPED.title,
      });
      expect(
        receipts.map((receipt) => receipt.getAttribute("data-state")),
      ).toEqual(["outcome"]);
      expect(view.queryByText(RECEIVED_WORDS)).toBeNull();
      for (const receipt of receipts)
        expect(receipt.querySelector("[data-slot=stop-mark]")).not.toBeNull();
    },
    TEST_MS,
  );

  test(
    "two jobs stopped together stay two replies: each receipt gives way only to its own job's outcome, with one Inspect work each",
    async () => {
      const stopped = (job: Job, shape: "stop-received" | "stop") =>
        taskReportMessageId(
          "failed",
          job.id,
          shapedReportOnce(shape, `${job.id}-s1`),
        );
      const { view } = draw([
        ...handedOut(STOPPED, "Send the weekly digest."),
        ...handedOut(FAILED, "Review the billing pull requests."),
        {
          id: stopped(STOPPED, "stop-received"),
          role: "assistant",
          content: RECEIVED_WORDS,
        },
        {
          id: stopped(FAILED, "stop-received"),
          role: "assistant",
          content: RECEIVED_WORDS,
        },
        {
          id: stopped(STOPPED, "stop"),
          role: "assistant",
          content: OUTCOME_WORDS,
        },
      ]);
      const states = async (job: Job) =>
        (await view.findAllByRole("group", { name: job.title })).map(
          (receipt) => receipt.getAttribute("data-state"),
        );
      expect(await states(STOPPED)).toEqual(["outcome"]);
      expect(await states(FAILED)).toEqual(["received"]);
      for (const job of [STOPPED, FAILED])
        expect(
          await view.findAllByRole("link", {
            name: `Subthread: Inspect work: ${job.title}`,
          }),
        ).toHaveLength(1);
    },
    TEST_MS,
  );

  test(
    "a reload draws the same, and a Stop's outcome corrected in place redraws its words",
    async () => {
      draw(history());
      await settled();
      const before = drawn();
      cleanup();
      queryClient.clear();
      await settleReactWork();

      // Opened again: drawn fresh from history, with nothing cached.
      const { view, update } = draw(history());
      await settled();
      expect(drawn()).toEqual(before);
      await view.findByText(OUTCOME_WORDS);

      // A later receipt corrects the outcome: the same message, new words.
      update(history(CORRECTED_WORDS));
      await view.findByText(CORRECTED_WORDS);
      expect(view.queryByText(OUTCOME_WORDS)).toBeNull();
      expect(
        document.querySelectorAll(
          `[data-message-id="${OUTCOME_ID}"] [data-slot=stop-receipt][data-state=outcome]`,
        ).length,
      ).toBe(1);
    },
    TEST_MS,
  );

  /*
   * FOUND ON STAGING (1.5, build 358): a job the person took over was drawn in the main chat as their
   * Stop: its link read "Stopped" and its take-over word sat in a Stop's receipt. A take over holds the
   * job; it ends nothing. Its word is a reply of its own (shape `held`), no Stop receipt, and its link
   * says the person holds it, neither stopped nor at work, live and on a reload.
   */
  test(
    "a job taken over is held, never stopped: its word is no Stop receipt, and its link says the person holds it",
    async () => {
      const HELD: Job = {
        id: "task-held",
        title: "Pricing page draft",
        thread: "c-held",
        status: "ready_for_review",
      };
      server.use(
        http.get(`${ORG}/tasks/${HELD.id}`, () =>
          HttpResponse.json({
            task: {
              ...apiTask(HELD),
              status: "working",
              jobState: "held",
              heldSteps: ["ls"],
            },
          }),
        ),
      );
      const messages: Message[] = [
        ...handedOut(HELD, "Draft the pricing page."),
        {
          id: taskReportMessageId(
            "failed",
            HELD.id,
            shapedReportOnce("held", "h1"),
          ),
          role: "assistant",
          content:
            "You took over. I've paused, and I'll carry on from here when you hand it back.",
        },
      ];
      const heldNow = () => {
        const row = document.querySelector(
          `[data-slot=hand-row][data-title="${HELD.title}"]`,
        );
        return {
          held: row?.hasAttribute("data-job-held") ?? false,
          state: row?.getAttribute("data-state") ?? null,
          receipts: document.querySelectorAll("[data-slot=stop-receipt]")
            .length,
          shape:
            document
              .querySelector(
                `[data-slot=task-report][data-task-id="${HELD.id}"]`,
              )
              ?.getAttribute("data-shape") ?? null,
        };
      };
      const expected = {
        held: true,
        state: "working",
        receipts: 0,
        shape: "held",
      };
      draw(messages);
      await waitFor(() => expect(heldNow()).toEqual(expected), {
        timeout: SETTLE_MS,
      });
      cleanup();
      queryClient.clear();
      await settleReactWork();
      // Opened again: drawn fresh from history, with nothing cached.
      draw(messages);
      await waitFor(() => expect(heldNow()).toEqual(expected), {
        timeout: SETTLE_MS,
      });
    },
    TEST_MS,
  );

  test(
    "with the new design off, today's reports are drawn as before: no Inspect work, no Stop receipt",
    async () => {
      const { view } = draw(history(), { redesign: false });
      await view.findByText(OUTCOME_WORDS);
      await settleReactWork();
      expect(document.querySelector("[data-slot=quiet-thread]")).toBeNull();
      expect(document.querySelector("[data-slot=stop-receipt]")).toBeNull();
      expect(document.querySelector("[data-reply-bubble]")).toBeNull();
    },
    TEST_MS,
  );
});
