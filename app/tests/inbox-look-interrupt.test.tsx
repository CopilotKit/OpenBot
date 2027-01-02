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
import userEvent from "@testing-library/user-event";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import {
  type Asked,
  answerServer,
  LOOK_ASKED,
  LOOK_ENTRY,
  LOOK_REQUEST,
  PERSON,
  type World,
  writesIn,
} from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT'S OWN QUESTION WITH NO CONVERSATION TO ANSWER IT IN, ANSWERED ON ITS INBOX ROW. A check-in's
 * look runs in a thread no conversation shows; when its connected Bot asks its person with AG-UI's own
 * interrupt, the server lists it as a card with no conversation, its request answered here. Its row
 * opens in place (Answer, or Review for a yes-or-no), as a question or an approval does, and the
 * answer goes by the request's id at the version shown; the row then leaves For review. Before, the
 * row had no button at all: a card was only ever answered in its conversation, and this one has none.
 *
 * The app as it ships (its route tree, frames and pages) against inbox-scene.ts, a fake of OpenBot's
 * API at the fetch boundary in the API's own shapes. Desktop 1440 and phone 390.
 */

let world: World;
let asked: Asked[];
let unanswered: string[];
const originalFetch = globalThis.fetch;
const ANSWER = `${PERSON}/requests/${LOOK_REQUEST}/answer`;
const LONG = { timeout: 10_000 };

type Viewport = { width: number; height: number };
const DESKTOP: Viewport = { width: 1440, height: 900 };
const PHONE: Viewport = { width: 390, height: 844 };
const viewport = (size: Viewport) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: Viewport) => void };
    }
  ).happyDOM.setViewport(size);

/*
 * happy-dom answers a media query list ("a, b") as never matching, where a browser matches it when
 * any of its queries does. The phone layout is such a list, so each query of a list is asked on its
 * own, as a browser reads it.
 */
let ownMatchMedia: typeof window.matchMedia | undefined;
function readMediaListsAsABrowserDoes() {
  const own = window.matchMedia.bind(window);
  ownMatchMedia = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = own(query);
    const each = query.split(",").map((one) => own(one.trim()));
    if (each.length < 2) return list;
    Object.defineProperty(list, "matches", {
      get: () => each.some((one) => one.matches),
    });
    return list;
  };
}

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
  viewport(DESKTOP);
  if (ownMatchMedia) window.matchMedia = ownMatchMedia;
  ownMatchMedia = undefined;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openInbox() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/inbox"] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const lookRow = () =>
  document.querySelector<HTMLElement>(
    `[data-inbox-page] article.inbox-row[data-entry-key="${LOOK_ENTRY}"]`,
  );

/** The look's row, opened in place by its own toggle; the group that opens under it. */
async function openLook(label: "Answer" | "Review") {
  const row = await waitFor(() => {
    const found = lookRow();
    if (!found) throw new Error("no look row yet");
    return found;
  }, LONG);
  // Its request is read before it is opened, so it answers by the request.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  const toggle = within(row).getByRole("button", {
    name: `${label} · ${LOOK_ASKED}`,
  });
  fireEvent.click(toggle);
  await waitFor(
    () => expect(toggle.getAttribute("aria-expanded")).toBe("true"),
    LONG,
  );
  const group = await waitFor(
    () => within(row).getByRole("group", { name: `${label} · ${LOOK_ASKED}` }),
    LONG,
  );
  return { row, group };
}

const answersSent = () =>
  asked
    .filter((one) => one.method === "POST" && one.path === ANSWER)
    .map((one) => JSON.parse(one.body ?? "{}"));

async function answeredAndGone() {
  await waitFor(() => expect(lookRow()).toBeNull(), LONG);
  // Nothing else was written: answering is the one write.
  expect(writesIn(asked)).toEqual([`POST ${ANSWER}`]);
}

test("on a phone, the look's question opens in place with a reply box, and the reply is its answer", async () => {
  viewport(PHONE);
  readMediaListsAsABrowserDoes();
  world.lookAsks = "question";
  openInbox();
  // The phone's frame is up, its tab bar counting the look's question with the rest.
  const inboxTab = () =>
    document.querySelector<HTMLElement>('[data-phone-tab="inbox"]');
  const saidOf = (tab: HTMLElement | null) =>
    document.getElementById(tab?.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  await waitFor(() => expect(saidOf(inboxTab())).toBe("8 for review"), LONG);
  const { group } = await openLook("Answer");
  const box = within(group).getByRole("textbox", {
    name: "Reply to Growth Analyst",
  });
  const user = userEvent.setup({ document });
  await user.type(box, "Lisbon{Enter}");
  await answeredAndGone();
  expect(answersSent()).toEqual([{ version: 1, response: "Lisbon" }]);
}, 60_000);

test("the look's yes-or-no opens in place with Deny and Allow, and Allow answers it", async () => {
  viewport(DESKTOP);
  world.lookAsks = "approval";
  openInbox();
  const { group } = await openLook("Review");
  within(group).getByRole("button", { name: "Deny" });
  fireEvent.click(within(group).getByRole("button", { name: "Allow" }));
  await answeredAndGone();
  expect(answersSent()).toEqual([{ version: 1, decision: "allow_once" }]);
}, 60_000);
