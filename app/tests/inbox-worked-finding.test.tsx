import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  FINDING_ENTRY,
  FINDING_ID,
  WORK_TASK,
  type World,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * A FINDING BEING WORKED ON IS IN THE INBOX TAB THAT SAYS WHERE ITS WORK STANDS, AND OPENS IN ITS
 * CONVERSATION.
 *
 * Found on staging (1.5, E2E 357 A4, task threads off): after Work on it the finding was in no tab,
 * In progress said "No tasks in progress." and Done today was empty, so there was no way back to
 * it. The server now lists it (tasks/task-list.ts `workedItemsQuery`): In progress while its Bot
 * works on it, Done today once its Bot answered, under the entry id it had for review. This holds
 * the app to it: the app as it ships (its route tree, frames and pages) against the fake of
 * OpenBot's API at the fetch boundary (inbox-scene.ts), in each of the two states. The row is in
 * that tab and no other, and opening it, by its title or from the finding's own page, lands in the
 * conversation Work on it made.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];

const originalFetch = globalThis.fetch;
const LONG = { timeout: 10_000 };

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  world = { scene: "inbox", usedUp: false, redesign: true };
  asked = [];
  unanswered = [];
  queryClient.clear();
  hideCardNeeded();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      answerServer(world, input, init, { asked, unanswered }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openApp(at: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

const page = () =>
  document.querySelector<HTMLElement>("[data-inbox-page]") as HTMLElement;

/** The three tabs, in the design's order: For review, In progress, Done today. */
const tabs = () =>
  within(
    within(page()).getByRole("group", { name: "Inbox status" }),
  ).getAllByRole("button");

/** The finding's row, drawn or not. */
const findingRow = () =>
  document.querySelector<HTMLElement>(
    `[data-inbox-page] article.inbox-row[data-entry-key="${FINDING_ENTRY}"]`,
  );

/** Every read the app started has come back, and what came of it is drawn. */
async function settled() {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  await settleReactWork();
}

/** Press a tab, and wait for it to be the one shown. */
async function show(tab: number) {
  await waitFor(() => expect(tabs()).toHaveLength(3), LONG);
  fireEvent.click(tabs()[tab] as HTMLElement);
  await waitFor(
    () => expect(tabs()[tab]?.getAttribute("aria-pressed")).toBe("true"),
    LONG,
  );
  await settled();
}

const FOR_REVIEW = 0;
const IN_PROGRESS = 1;
const DONE_TODAY = 2;

for (const [stands, state, tab] of [
  ["working", "being_handled", IN_PROGRESS],
  ["done", "done", DONE_TODAY],
] as const)
  test(`a finding worked on in its own conversation (${stands}) is listed in its tab alone and opens in that conversation`, async () => {
    world.inItsConversation = stands;
    const router = openApp("/inbox");
    await waitFor(() => expect(page()).not.toBeNull(), LONG);
    await settled();

    // Not for review any more, and not in the other tab either.
    for (const other of [FOR_REVIEW, IN_PROGRESS, DONE_TODAY]) {
      if (other === tab) continue;
      await show(other);
      expect(findingRow()).toBeNull();
    }

    // In its own tab, in its state, its title a link to the conversation Work on it made.
    await show(tab);
    await waitFor(() => expect(findingRow()).not.toBeNull(), LONG);
    const row = findingRow() as HTMLElement;
    expect(row.getAttribute("data-state")).toBe(state);
    const title = row.querySelector<HTMLAnchorElement>("a.inbox-row-main");
    expect(title?.getAttribute("href")).toBe(
      `/channel/${WORK_TASK.conversationId}`,
    );
    fireEvent.click(title as HTMLElement);
    await waitFor(
      () =>
        expect(router.state.location.pathname).toBe(
          `/channel/${WORK_TASK.conversationId}`,
        ),
      LONG,
    );
  }, 60_000);

test("the finding's own page, once it is worked on in its conversation, opens that conversation", async () => {
  world.inItsConversation = "working";
  const router = openApp(`/inbox/findings/${FINDING_ID}`);
  await waitFor(
    () =>
      expect(router.state.location.pathname).toBe(
        `/channel/${WORK_TASK.conversationId}`,
      ),
    LONG,
  );
}, 60_000);
