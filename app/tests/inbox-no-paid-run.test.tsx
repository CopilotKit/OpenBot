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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  FINDING_ENTRY,
  FINDING_ID,
  inboxReadsUnanswered,
  type World,
  writesIn,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * OPENING INBOX NEVER STARTS A RUN THE PERSON PAYS FOR.
 *
 * The old Chief of Staff page started its first look, a real model run, the moment it opened for a
 * person whose Chief of Staff had never looked (setUpChiefOfStaff). Inbox takes its place in the new
 * design, and only the person's own press starts anything. So: the app as it ships (its generated
 * route tree, its sign-in gate, frames and pages) against a fake of OpenBot's API at the fetch
 * boundary (inbox-scene.ts), in the world where the old page would have started that look. Opening
 * Inbox, every tab, a finding's page, a row by its address, a review opened and Back must send
 * nothing but reads: no setUpChiefOfStaff, runCheckIn, startCheckInItem, workOnCheckInItem,
 * runRoutine, runGoal, nor any other write.
 *
 * And the one press that does start a run, Work on it on a finding, is held at the card check
 * (stopIfNeedsCard) when the free trial is used up and no card is on file: its dialog opens and
 * nothing is sent.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];

const originalFetch = globalThis.fetch;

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
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** The page region, once drawn. */
const region = () =>
  waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(
        "main[data-inbox-page]",
      );
      if (!found) throw new Error("no Inbox yet");
      return found;
    },
    { timeout: 10_000 },
  );

/** One row of the list, by its Tasks-list entry id, once drawn. */
const row = (key: string) =>
  waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(
        `main[data-inbox-page] article.inbox-row[data-entry-key="${key}"]`,
      );
      if (!found) throw new Error(`no row ${key} yet`);
      return found;
    },
    { timeout: 10_000 },
  );

/** Every read the app started has come back, and what came of it is drawn. */
async function settled() {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), {
    timeout: 10_000,
  });
  await settleReactWork();
}

test("opening Inbox, every tab, a finding, a row by its address, a review and Back only read", async () => {
  const { router } = openApp("/inbox");
  await region();
  await row(FINDING_ENTRY);
  await settled();

  // Every tab, each pressed in turn.
  // Found again each time: pressing one changes the page's address, and the tabs are drawn anew.
  const tabs = () =>
    within(
      within(
        document.querySelector("main[data-inbox-page]") as HTMLElement,
      ).getByRole("group", { name: "Inbox status" }),
    ).getAllByRole("button");
  expect(tabs()).toHaveLength(3);
  for (const at of [1, 2, 0]) {
    fireEvent.click(tabs()[at] as HTMLElement);
    await waitFor(
      () => expect(tabs()[at]?.getAttribute("aria-pressed")).toBe("true"),
      { timeout: 10_000 },
    );
    await settled();
  }

  // The finding's page, from its row, and Back.
  const finding = await row(FINDING_ENTRY);
  fireEvent.click(finding.querySelector(".inbox-row-main") as HTMLElement);
  const LONG = { timeout: 10_000 };
  await waitFor(
    () =>
      expect(router.state.location.pathname).toBe(
        `/inbox/findings/${FINDING_ID}`,
      ),
    LONG,
  );
  await waitFor(
    () =>
      expect(
        document.querySelector("main[data-inbox-page] .inbox-finding"),
      ).not.toBeNull(),
    LONG,
  );
  await settled();
  act(() => router.history.back());
  await waitFor(
    () => expect(router.state.location.pathname).toBe("/inbox"),
    LONG,
  );
  await settled();

  // A row by its address opens in place; its review closed and opened again by pressing; Back.
  const toggle = () =>
    document.querySelector<HTMLElement>(
      'main[data-inbox-page] article.inbox-row[data-entry-key="task:targets"] .inbox-review-toggle',
    );
  await act(() =>
    router.navigate({
      to: "/inbox",
      search: { entry: "task:targets" },
    } as never),
  );
  await row("task:targets");
  const expanded = (state: "true" | "false") =>
    waitFor(
      () => expect(toggle()?.getAttribute("aria-expanded")).toBe(state),
      LONG,
    );
  await expanded("true");
  await settled();
  fireEvent.click(toggle() as HTMLElement);
  await expanded("false");
  fireEvent.click(toggle() as HTMLElement);
  await expanded("true");
  await settled();
  act(() => router.history.back());
  await settled();

  expect(asked.some((one) => one.path.endsWith("/task-list"))).toBe(true);
  expect(writesIn(asked)).toEqual([]);
  expect(inboxReadsUnanswered(unanswered)).toEqual([]);
}, 60_000);

// Held until the old addresses' redirects are fused in (they come with the screen guide's branch):
// switch this back to `test` then.
test.skip("the old Chief of Staff addresses land on Inbox and start nothing either", async () => {
  for (const [from, to] of [
    ["/chief-of-staff", "/inbox"],
    ["/chief-of-staff/tasks", "/inbox"],
    [`/items/${FINDING_ID}`, `/inbox/findings/${FINDING_ID}`],
  ] as const) {
    const { router } = openApp(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to), {
      timeout: 10_000,
    });
    await region();
    await settled();
    cleanup();
    queryClient.clear();
  }
  expect(writesIn(asked)).toEqual([]);
}, 60_000);

test("Work on it, with the free trial used up and no card on file, stops at the card and sends nothing", async () => {
  world.usedUp = true;
  const { router } = openApp(`/inbox/findings/${FINDING_ID}`);
  const page = await region();
  // The plan as the app read it, before anybody presses anything.
  await waitFor(() =>
    expect(queryClient.getQueryData(planKeys.current())).toBeTruthy(),
  );
  await settled();
  // The app says the trial is used up as it opens; the person puts that away first.
  const told = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!found) throw new Error("no dialog yet");
    return found;
  });
  fireEvent.click(within(told).getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).toBeNull(),
  );
  fireEvent.click(within(page).getByRole("button", { name: "Work on it" }));
  await waitFor(() =>
    expect(document.querySelector('[role="dialog"]')).not.toBeNull(),
  );
  await settled();
  expect(writesIn(asked)).toEqual([]);
  expect(router.state.location.pathname).toBe(`/inbox/findings/${FINDING_ID}`);
}, 60_000);
