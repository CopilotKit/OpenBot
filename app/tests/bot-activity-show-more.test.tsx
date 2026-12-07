import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import {
  type ActivityItem,
  type BotActivity,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { taskKeys } from "@/lib/tasks/queries";
import { activityOf, botPath, sentRequest } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Activity after more work than one look holds. It used to list the newest 25 finished
 * items under Done and Failed and nothing past them, with nothing saying more had finished. Now Show
 * more reads the rest a page at a time, from the cursor the activity carries, until the server says
 * there is no more; and against a server that offers no more, there is no Show more.
 */
beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "bot-busy";
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** A finished run, newest first by `n`: every fifth one failed. */
function finished(n: number): ActivityItem {
  return {
    id: `routine-run:run-${n}`,
    kind: "routine",
    title: `Morning summary ${n}`,
    detail: null,
    status: n % 5 === 4 ? "failed" : "succeeded",
    at: new Date(Date.UTC(2026, 10, 30) - n * 60_000).toISOString(),
    channelId: null,
    needsYou: false,
    stoppable: false,
    cancellable: false,
  };
}
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => finished(from + index));

async function renderActivity(activity: BotActivity) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(botLifecycleKeys.activity(BOT), activity);
  queryClient.setQueryData(taskKeys.list, []);
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person",
    email: "person@example.test",
    role: "user",
  });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: BOT, name: "Busy Bot" },
  ]);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <BotActivitySections agentId={BOT} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await view.findByText("Done");
  return view;
}

test("Show more reads the rest of the finished work a page at a time, into Done and Failed, until there is no more", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    asked.push(sent.path);
    const url = new URL(sent.path, "http://openbot.invalid");
    if (url.pathname !== `${botPath(BOT)}/activity/completed`)
      return Response.json({ error: "not served" }, { status: 404 });
    const cursor = url.searchParams.get("cursor");
    return cursor === "after-25"
      ? Response.json({ completed: range(25, 50), nextCursor: "after-50" })
      : Response.json({ completed: range(50, 60), nextCursor: null });
  }) as unknown as typeof fetch;

  const view = await renderActivity(
    activityOf({ completed: range(0, 25), completedNextCursor: "after-25" }),
  );
  expect(view.getByText("Morning summary 24")).toBeTruthy();
  expect(view.queryByText("Morning summary 25")).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Show more" }));
  await view.findByText("Morning summary 49");
  // A failed one lands under Failed, a finished one under Done.
  expect(view.getByText("Morning summary 29")).toBeTruthy();
  expect(view.getByText("Morning summary 30")).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Show more" }));
  await view.findByText("Morning summary 59");
  // The last page said there is no more, so nothing offers more.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull(),
  );
  // Each Show more is one read of the next page, from the cursor the page before carried.
  expect(asked.filter((path) => path.includes("/activity/"))).toEqual([
    `${botPath(BOT)}/activity/completed?limit=25&cursor=after-25`,
    `${botPath(BOT)}/activity/completed?limit=25&cursor=after-50`,
  ]);
  // Every finished item once.
  for (let n = 0; n < 60; n += 1)
    expect(view.getAllByText(`Morning summary ${n}`)).toHaveLength(1);
});

/** Something the Bot asked the person and is waiting on, newest first by `n`. */
function waiting(kind: "question" | "approval", n: number): ActivityItem {
  return {
    id: `${kind}:${kind}-${n}`,
    kind,
    title: `${kind === "question" ? "Which account" : "Send invoice"} ${n}`,
    detail: null,
    status: "waiting for you",
    at: new Date(Date.UTC(2026, 10, 30) - n * 1000).toISOString(),
    channelId: null,
    needsYou: true,
    stoppable: false,
    cancellable: false,
  };
}

test("Needs you shows each kind's newest few and folds the rest of it behind Show N more, every item a click away", async () => {
  const questions = Array.from({ length: 130 }, (_, n) =>
    waiting("question", n),
  );
  const approvals = Array.from({ length: 5 }, (_, n) => waiting("approval", n));
  const view = await renderActivity(
    activityOf({
      inProgress: [...questions, ...approvals],
      completed: range(0, 1),
      completedNextCursor: null,
    }),
  );
  await view.findByText("Needs you");
  expect(view.getByText("Which account 2")).toBeTruthy();
  expect(view.queryByText("Which account 3")).toBeNull();
  expect(view.getByText("Send invoice 2")).toBeTruthy();
  expect(view.queryByText("Send invoice 3")).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Show 127 more" }));
  await view.findByText("Which account 129");
  for (let n = 0; n < 130; n += 1)
    expect(view.getAllByText(`Which account ${n}`)).toHaveLength(1);
  // The approvals keep their own fold until they are opened too.
  expect(view.queryByText("Send invoice 3")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Show 2 more" }));
  await view.findByText("Send invoice 4");
  expect(view.queryByRole("button", { name: /^Show \d+ more$/ })).toBeNull();
});

test("no Show more when the activity holds all the finished work", async () => {
  const view = await renderActivity(
    activityOf({ completed: range(0, 3), completedNextCursor: null }),
  );
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("no Show more against a server older than it, which offers no more than the newest", async () => {
  const view = await renderActivity(activityOf({ completed: range(0, 25) }));
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
});
