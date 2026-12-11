import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { RoutineRuns } from "@/components/routines/routine-runs";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { pathOf, routineRunsPath } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * What started a run, as a routine's run history says it in a goal's schedules. A run a person
 * started read "Run now", the words on the button that starts one, so the record of it read as a
 * second button. It reads "Manual", beside "Scheduled" and "Triggered".
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ROUTINE: RoutineRecord = {
  id: "routine-1",
  botId: "lead-desk",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "Europe/Madrid",
  instruction: "Send me a summary of yesterday's new leads",
  title: "Morning leads",
  conversation: {
    id: "conversation-1",
    name: "Lead Desk",
    title: "Leads",
    gone: false,
  },
  enabled: true,
  nextRunAt: "2099-01-01T08:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
};

const run = (id: string, source: string) => ({
  id,
  status: "succeeded",
  startedAt: new Date(Date.now() - 20_000).toISOString(),
  finishedAt: new Date().toISOString(),
  error: null,
  source,
});

test("a run a person started reads Manual, beside Scheduled and Triggered, and never Run now", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (pathOf(input) === routineRunsPath(ROUTINE.id))
      return Response.json({
        runs: [
          run("run-1", "run_now"),
          run("run-2", "schedule"),
          run("run-3", "trigger"),
        ],
        nextCursor: null,
      });
    return Response.json({});
  }) as unknown as typeof fetch;

  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <RoutineRuns routine={ROUTINE} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  await view.findByText(/^Manual · /);
  const rows = view.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toStartWith("SucceededManual · ");
  expect(rows[1]).toStartWith("SucceededScheduled · ");
  expect(rows[2]).toStartWith("SucceededTriggered · ");
  expect(view.container.textContent).not.toContain("Run now");
});
