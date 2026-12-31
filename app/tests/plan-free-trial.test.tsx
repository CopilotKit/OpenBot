import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { environmentManager, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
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
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Composer } from "@/components/channels/composer/composer";
import { PlanBanner } from "@/components/layout/plan-banner";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { GoalPage } from "@/components/responsibilities/goal-page";
import { RoutinePage } from "@/components/routines/routine-page";
import type {
  OrganizationPlan,
  OrganizationSeatPrice,
} from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { stoppedReason } from "@/lib/copilot/stopped-turn";
import { billingQueryOptions } from "@/lib/licence/billing";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import {
  forgetCardNeededRefusal,
  forgetTrialUsedUpAnnounced,
  hideCardNeeded,
  rememberTrialUsedUpAnnounced,
} from "@/lib/plan/card-needed";
import { planKeys, stopIfNeedsCard } from "@/lib/plan/queries";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * OpenBot Cloud's free usage-based trial, where the person meets it: the Plan row in Settings shows
 * how much is used as a bar and a percentage, and once it is used up one dialog says so plainly,
 * with the size of the trial and the price, and opens in place of every AI action they try. Closing
 * it lasts until the next try. A refusal from the server (PLAN_REQUIRED, 402) opens it too, so an
 * action no screen checked first still says why. An admin gets the way to add a card, a member is
 * told who to ask.
 *
 * The app's own screens and its one query client, against a server answering at the API's
 * addresses: the plan read (getOrganizationPlan) as the spec words it, and every write recorded, so
 * "instead of calling the server" is a request that was never made.
 */

const ORG = "org_ana";
const ADD_CARD = `/api/auth/hosted/checkout?organizationId=${ORG}`;
const PLAN_PATH = `/api/v2/organizations/${ORG}/plan`;

let plan: OrganizationPlan;
/** What the server answers a write with: a run started, or refused for want of a plan. */
let refuseRuns = false;
/** While set, the plan read waits for it: a server slow to answer. */
let planHeld: Promise<void> | null = null;
/**
 * What the server says the seats cost: amounts no price list has, since the app must show the answer
 * and hold none of its own. "unreachable" when the server couldn't read it.
 */
let price: OrganizationSeatPrice | null | "unreachable" = null;
const SEVEN_SEATS = { seats: 7, monthlyCents: 7150, nextSeatCents: 1300 };
/** While set, the price read waits for it. */
let priceHeld: Promise<void> | null = null;
/** How often the price was asked for. */
let priceReads = 0;
const writes: string[] = [];
/** The organization's members, as the members list answers them. */
let members: {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
}[] = [];
/** The person's Bots, as the Bots list answers them. */
let bots: {
  id: string;
  name: string;
  avatarSeed: string;
  hidden: boolean;
  mine: boolean;
}[] = [];

/** Six of the person's own Bots, for the dialog's row of paused Bots. */
const sixBots = () =>
  ["Scout", "Ledger", "Pixel", "Atlas", "Juno", "Otto"].map((name) => ({
    id: name.toLowerCase(),
    name,
    avatarSeed: name,
    hidden: false,
    mine: true,
  }));

/** A Bot somebody else made and shared with the person: not theirs to call paused. */
const sharedBot = {
  id: "shared",
  name: "Team Helper",
  avatarSeed: "Team Helper",
  hidden: false,
  mine: false,
};

/** Who is in the organization: Ana, a member, and its owner and an admin. */
const ACME = [
  {
    id: "ana",
    name: "Ana Lopez",
    email: "ana@example.com",
    image: null,
    role: "member",
  },
  {
    id: "priya",
    name: "Priya Raman",
    email: "priya@example.com",
    image: null,
    role: "admin",
  },
  {
    id: "ines",
    name: "Ines Duarte",
    email: "ines@example.com",
    image: null,
    role: "owner",
  },
];

/** Ana, signed in, as the app has read her before any screen draws. */
function signedIn() {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    role: "owner",
  });
}

const originalFetch = global.fetch;
let wasServer = true;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  environmentManager.setIsServer(() => wasServer);
  GlobalRegistrator.unregister();
});

beforeEach(() => {
  queryClient.clear();
  forgetTrialUsedUpAnnounced();
  forgetCardNeededRefusal();
  hideCardNeeded();
  writes.length = 0;
  refuseRuns = false;
  planHeld = null;
  price = SEVEN_SEATS;
  priceHeld = null;
  priceReads = 0;
  members = [];
  bots = [];
  setCurrentOrganization(ORG);
  signedIn();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        writes.push(`${method} ${url.pathname}`);
        if (refuseRuns)
          return Response.json(
            {
              type: "https://open.bot/errors/plan-required",
              title: "This organization needs a plan.",
              status: 402,
              detail:
                "You've used your free trial. Add a card to keep your Bots running for $5 a month for each member.",
              code: "PLAN_REQUIRED",
              addCardUrl: ADD_CARD,
            },
            {
              status: 402,
              headers: { "content-type": "application/problem+json" },
            },
          );
        return Response.json({ queued: true }, { status: 202 });
      }
      if (url.pathname === PLAN_PATH) {
        if (planHeld) await planHeld;
        return Response.json(plan);
      }
      if (url.pathname === `/api/v2/organizations/${ORG}/billing`)
        return Response.json(
          { status: 404, code: "NOT_FOUND" },
          { status: 404 },
        );
      if (url.pathname === `${PLAN_PATH}/price`) {
        priceReads += 1;
        if (priceHeld) await priceHeld;
        return price === "unreachable"
          ? Response.json(
              { status: 400, title: "Bad request", detail: "Not just now." },
              {
                status: 400,
                headers: { "content-type": "application/problem+json" },
              },
            )
          : Response.json({ price });
      }
      // Every list a screen here reads, empty but the members and the Bots.
      return Response.json({
        members,
        bots,
        invitations: [],
        runs: [],
        triggers: [],
        nextCursor: null,
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  global.fetch = originalFetch;
});

const usedUp = (admin: boolean): OrganizationPlan => ({
  required: true,
  status: "none",
  freeRunsUsedPercent: 100,
  freeRunsAllowance: 500,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: admin ? ADD_CARD : null,
});

/** A CopilotKit employee past the free allowance, as the server answers: still free, never a card. */
const employeeUsedUp = (): OrganizationPlan => ({
  required: true,
  status: "free",
  freeRunsUsedPercent: 100,
  freeRunsAllowance: 500,
  copilotKitEmployee: true,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
});

const EMPLOYEE_LINE =
  "Free because you're a CopilotKit employee. Thanks, Uncle Atai!";
const SENTRY_ALT =
  "Sentry, a white golden retriever, sitting on a rock above a mountain meadow";

const routine: RoutineRecord = {
  id: "routine-1",
  botId: "bot-1",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Check the queue.",
  title: "Morning queue check",
  conversation: { id: "c1", name: null, title: "Queue", gone: false },
  enabled: true,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-10T08:00:00Z",
};

const goal: ResponsibilityRecord = {
  id: "goal-1",
  botId: "bot-1",
  conversationId: "c1",
  threadId: "t1",
  title: "Watch the queue",
  instruction: "Tell me when the queue backs up.",
  successCriteria: "The queue is empty.",
  status: "active",
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
};

/** A screen of the app with the one dialog the signed-in layout mounts beside it. */
function open(screen: ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <>
            {screen}
            <CardNeededDialog />
          </>
        ),
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The plan as the app already read it, as it is by the time anybody presses anything. */
async function planRead() {
  await queryClient.fetchQuery({
    queryKey: planKeys.current(),
    queryFn: () => plan,
  });
}

const dialog = () => document.querySelector('[role="dialog"]');

/** Let the dialog's opening or closing finish, inside act, as its animation's updates need. */
async function settled() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 50));
  });
}

/** Waits, inside act, for the dialog to open: the plan read it opens on answers on its own time. */
async function opened() {
  for (let tries = 0; tries < 40 && !dialog(); tries++) await settled();
  await settled();
  expect(dialog()).not.toBeNull();
}

async function dismiss() {
  const close = document.querySelector(
    '[data-slot="dialog-close"]',
  ) as HTMLElement;
  await act(async () => {
    fireEvent.click(close);
  });
  await settled();
  expect(dialog()).toBeNull();
}

test("on the free trial the Plan row shows how much is used, and once paid the plan", async () => {
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 42,
    trialEndsAt: null,
    renewsAt: null,
    // Never sent while runs are left, even to an admin.
    addCardUrl: null,
  };
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: true,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  const view = open(<OrganizationSettingsPage />);

  const bar = await view.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("42");
  expect(bar.textContent).toContain("Free trial");
  expect(bar.textContent).toContain("42% used");
  // Never a count or a limit, and nothing to add while runs are left.
  expect(view.container.textContent).not.toMatch(/\b500\b|runs left/);
  expect(view.queryByRole("link", { name: "Add a card" })).toBeNull();
  expect(dialog()).toBeNull();
  cleanup();

  plan = {
    required: true,
    status: "active",
    trialEndsAt: null,
    renewsAt: "2026-12-20T12:00:00Z",
    addCardUrl: null,
  };
  await queryClient.invalidateQueries({ queryKey: planKeys.all });
  const paid = open(<OrganizationSettingsPage />);
  await paid.findByText(/^Active, renews /);
  expect(paid.queryByRole("progressbar")).toBeNull();
});

test("once the trial is used up, the dialog says so once, and then opens in place of every AI action", async () => {
  plan = usedUp(true);
  bots = [sharedBot, ...sixBots()];
  members = ACME;
  const sent: string[] = [];
  const view = open(
    <>
      <Composer
        compact
        initialValue="Summarize this week's signups"
        onSubmit={(draft) => {
          sent.push(draft.text);
        }}
      />
      <RoutinePage back={{ to: "/" }} routine={routine} />
      <GoalPage back={{ to: "/" }} goal={goal} routines={[]} />
    </>,
  );

  // The first read that says it's used up opens it, saying it plainly.
  await opened();
  await waitFor(() =>
    expect(dialog()?.textContent).toContain(
      "All 500 Bot runs in your free trial are used, so your 6 Bots are paused. Your Bots, conversations and memory are all kept.",
    ),
  );
  // Four of the Bots drawn, the rest counted, and marked paused.
  const paused = dialog()?.querySelector('[data-slot="paused-bots"]');
  const drawn = [
    ...(paused?.querySelectorAll('[role="img"][aria-label]') ?? []),
  ].map((orb) => orb.getAttribute("aria-label"));
  expect([...new Set(drawn)]).toEqual(["Scout", "Ledger", "Pixel", "Atlas"]);
  expect(paused?.textContent).toBe("+2Paused");
  // The bar, full.
  const bar = dialog()?.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute("aria-valuenow")).toBe("100");
  expect(bar?.textContent).toContain("100% used");
  // The plan card: the price and what the card does. No total: the API sends no billed count.
  await waitFor(() =>
    expect(dialog()?.querySelector("[data-plan-card]")).not.toBeNull(),
  );
  const card = dialog()?.querySelector("[data-plan-card]")?.textContent ?? "";
  expect(card).toContain("Keep your Bots running");
  expect(card).toContain("$5 per member a month");
  expect(card).toContain("Your Bots run again as soon as the card is added");
  expect(card).toContain("Covers everyone in this organization");
  expect(card).not.toMatch(/members|\$15/);
  const said = dialog()?.textContent ?? "";
  expect(said).not.toContain(EMPLOYEE_LINE);
  expect(said).not.toContain("Ask an admin");
  expect(view.queryByAltText(SENTRY_ALT)).toBeNull();
  const pay = view.getByRole("link", { name: "Add a card" });
  expect(pay.getAttribute("href")).toBe(ADD_CARD);
  // Not now closes it, as the × does.
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Not now" }));
  });
  await settled();
  expect(dialog()).toBeNull();
  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  await dismiss();

  const tries: [string, () => HTMLElement][] = [
    ["send a message", () => view.getByLabelText("Send message")],
    [
      "Run now on a routine",
      () =>
        view.getByRole("button", {
          name: "Run the routine scheduled Weekdays at 09:00 now",
        }),
    ],
    [
      "Run now on a goal",
      () => {
        const row = [...view.container.querySelectorAll("button")].find(
          (button) => button.textContent?.startsWith("Run now"),
        );
        if (!row) throw new Error("no Run now on the goal");
        return row;
      },
    ],
  ];
  for (const [what, control] of tries) {
    await act(async () => {
      fireEvent.click(control());
    });
    await settled();
    expect(dialog(), what).not.toBeNull();
    await dismiss();
  }
  // And the next try opens it again.
  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  expect(dialog()).not.toBeNull();

  // Nothing reached the server, and the words are still in the box to send later.
  expect(writes).toEqual([]);
  expect(sent).toEqual([]);
  expect(view.container.textContent).toContain("Summarize this week's signups");
});

test("a person whose only Bots are shared with them isn't told any are paused", async () => {
  plan = usedUp(true);
  bots = [sharedBot];
  open(null);
  await opened();
  await settled();
  expect(dialog()?.querySelector('[data-slot="paused-bots"]')).toBeNull();
  expect(dialog()?.textContent).toContain(
    "All 500 Bot runs in your free trial are used. Your Bots",
  );
  expect(dialog()?.textContent).not.toContain("paused");
});

test("a member is told which admins to ask, as rows, and Got it closes it", async () => {
  plan = usedUp(false);
  members = ACME;
  bots = sixBots().slice(0, 1);
  const view = open(null);
  await opened();
  await waitFor(() =>
    expect(
      dialog()?.querySelector('[data-slot="admins-to-ask"]'),
    ).not.toBeNull(),
  );
  const ask =
    dialog()?.querySelector('[data-slot="admins-to-ask"]')?.textContent ?? "";
  expect(ask).toContain("Ask an admin to add a card");
  // Owners first, each with their address and role.
  expect(ask).toContain("Ines Duarteines@example.comOwner");
  expect(ask).toContain("Priya Ramanpriya@example.comAdmin");
  expect(ask.indexOf("Ines")).toBeLessThan(ask.indexOf("Priya"));
  expect(ask).not.toContain("Ana Lopez");
  expect(ask).toContain("It's $5 per member a month.");
  await waitFor(() =>
    expect(dialog()?.textContent).toContain("so your Bot is paused."),
  );
  expect(dialog()?.querySelector("[data-plan-card]")).toBeNull();
  expect(dialog()?.textContent).not.toContain(EMPLOYEE_LINE);
  expect(view.queryByAltText(SENTRY_ALT)).toBeNull();
  // Nothing to pay with: the only links start an email to an admin.
  expect(
    view.queryAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual([
    expect.stringMatching(/^mailto:ines@example\.com\?/),
    expect.stringMatching(/^mailto:priya@example\.com\?/),
  ]);
  expect(view.queryByRole("button", { name: "Not now" })).toBeNull();
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Got it" }));
  });
  await settled();
  expect(dialog()).toBeNull();
});

test("with no admin to name, a member is still told to ask one", async () => {
  plan = usedUp(false);
  const view = open(null);
  await opened();
  expect(dialog()?.textContent).toContain(
    "Ask an admin of this organization to add a card.",
  );
  // No Bots read: no row of them, and the line doesn't count them.
  expect(dialog()?.querySelector('[data-slot="paused-bots"]')).toBeNull();
  expect(dialog()?.textContent).toContain(
    "All 500 Bot runs in your free trial are used. Your Bots",
  );
  expect(view.queryAllByRole("link")).toHaveLength(0);
});

test("on an older server a failed payment says so, with no bar and no plan card, and Update card for an admin", async () => {
  plan = {
    required: true,
    status: "past_due",
    freeRunsUsedPercent: 100,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: ADD_CARD,
  };
  const view = open(null);
  await planRead();
  // Its `getBilling` has no such address, so the plan alone says whether Bots run.
  await queryClient.fetchQuery(billingQueryOptions());
  await act(async () => {
    stopIfNeedsCard();
  });
  await opened();
  const said = dialog()?.textContent ?? "";
  expect(said).toContain("Your last payment didn't go through");
  expect(said).toContain("Your Bots, conversations and memory are all kept.");
  expect(dialog()?.querySelector('[role="progressbar"]')).toBeNull();
  expect(dialog()?.querySelector("[data-plan-card]")).toBeNull();
  expect(
    view.getByRole("link", { name: "Update card" }).getAttribute("href"),
  ).toBe(ADD_CARD);
  expect(view.getByRole("button", { name: "Not now" })).not.toBeNull();
});

test("a run the server refuses for want of a plan opens the dialog, from a REST call or a Bot's run", async () => {
  // The plan read still says runs are left; the server knows better.
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 99,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
  };
  await planRead();
  refuseRuns = true;
  const view = open(<RoutinePage back={{ to: "/" }} routine={routine} />);
  await settleReactWork();
  expect(dialog()).toBeNull();

  plan = usedUp(true);
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", {
        name: "Run the routine scheduled Weekdays at 09:00 now",
      }),
    );
  });
  await opened();
  expect(writes).toEqual([
    `POST /api/v2/organizations/${ORG}/routines/routine-1/run`,
  ]);
  // Read again as it opened, so it names the trial the server now says was used.
  await waitFor(() =>
    expect(dialog()?.textContent).toContain(
      "All 500 Bot runs in your free trial are used",
    ),
  );
  await dismiss();

  // A Bot's run, refused the same way, as the runtime's client reports it.
  await act(async () => {
    stoppedReason(
      new Error(
        `REST run request failed: ${JSON.stringify({
          type: "https://open.bot/errors/plan-required",
          status: 402,
          detail: "You've used your free trial.",
          code: "PLAN_REQUIRED",
        })}`,
      ),
    );
  });
  await opened();
});

/*
 * Found on the end-to-end run: the dialog opened by itself again on every full page load (a
 * reload, a link opened afresh, Back from the payment page), because only the page remembered it
 * had. It opens by itself once for a person in an organization; after that only on an AI try.
 */
test("it opens by itself once, and not again when the page loads again", async () => {
  plan = usedUp(true);
  open(null);
  await opened();
  await dismiss();
  cleanup();

  // The page loaded again: its memory is gone, the browser's is not.
  forgetTrialUsedUpAnnounced("page");
  queryClient.clear();
  signedIn();
  const again = open(
    <Composer compact initialValue="Try again" onSubmit={() => undefined} />,
  );
  for (let tries = 0; tries < 5; tries++) await settled();
  expect(dialog()).toBeNull();

  // Still opens on an AI try.
  await act(async () => {
    fireEvent.click(again.getByLabelText("Send message"));
  });
  await opened();
});

/*
 * Found on the end-to-end run: opened by a refusal while the plan as last read still said runs were
 * left, an admin read the member's "Ask an admin" until the plan read again had answered. The
 * refusal carries the payment page only for an owner or an admin, so that decides it at once.
 */
test("opened by a refusal before the plan is read again, an admin is told to add a card", async () => {
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 99,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
  };
  await planRead();
  refuseRuns = true;
  const view = open(<RoutinePage back={{ to: "/" }} routine={routine} />);
  await settled();

  // The server is slow to say the plan again.
  let answer = () => {};
  planHeld = new Promise((resolve) => {
    answer = resolve;
  });
  plan = usedUp(true);
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", {
        name: "Run the routine scheduled Weekdays at 09:00 now",
      }),
    );
  });
  await opened();
  const said = dialog()?.textContent ?? "";
  expect(said).toContain("You've used your free trial");
  expect(said).not.toContain("Ask an admin");
  expect(
    view.getByRole("link", { name: "Add a card" }).getAttribute("href"),
  ).toBe(ADD_CARD);

  await act(async () => {
    answer();
  });
  await waitFor(() =>
    expect(dialog()?.textContent).toContain(
      "All 500 Bot runs in your free trial are used",
    ),
  );
  expect(dialog()?.textContent).not.toContain("Ask an admin");
});

/*
 * A CopilotKit employee never pays. Their trial is counted like everyone's, and once it is used up
 * the same dialog opens by itself once, in the same words, with a thank-you in place of the way to
 * pay. Their runs are never refused, so nothing stops an AI action and the dialog never opens on one,
 * and there is no blocked notice over the page.
 */
test("a CopilotKit employee past the cap is told once, with thanks and no way to pay, and their AI actions go through", async () => {
  plan = employeeUsedUp();
  const sent: string[] = [];
  const view = open(
    <>
      <PlanBanner />
      <Composer
        compact
        initialValue="Summarize this week's signups"
        onSubmit={(draft) => {
          sent.push(draft.text);
        }}
      />
      <RoutinePage back={{ to: "/" }} routine={routine} />
    </>,
  );

  await opened();
  const said = dialog()?.textContent ?? "";
  expect(said).toContain("You've used your free trial");
  expect(said).toContain(
    "Your free trial was 500 Bot runs, and they're all used.",
  );
  expect(said).toContain(
    "From now on, OpenBot is $5 a month for each member of this organization.",
  );
  expect(said).toContain(EMPLOYEE_LINE);
  expect(said).toContain("Sentry loves you too.");
  const photo = view.getByAltText(SENTRY_ALT);
  expect(photo.getAttribute("loading")).toBe("lazy");
  expect(said).not.toContain("Ask an admin");
  expect(said).not.toContain("Add a card");
  // Only a way to close.
  expect(dialog()?.querySelectorAll("a")).toHaveLength(0);
  expect(document.querySelector('aside[aria-label="Plan"]')).toBeNull();
  await dismiss();

  // Sending a message goes through, and Run now reaches the server; neither opens the dialog.
  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  expect(dialog()).toBeNull();
  await waitFor(() => expect(sent).toEqual(["Summarize this week's signups"]));
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", {
        name: "Run the routine scheduled Weekdays at 09:00 now",
      }),
    );
  });
  await waitFor(() =>
    expect(writes).toEqual([
      `POST /api/v2/organizations/${ORG}/routines/routine-1/run`,
    ]),
  );
  await settled();
  expect(dialog()).toBeNull();
  cleanup();

  // The page loaded again: it doesn't open by itself a second time.
  forgetTrialUsedUpAnnounced("page");
  queryClient.clear();
  signedIn();
  open(null);
  for (let tries = 0; tries < 5; tries++) await settled();
  expect(dialog()).toBeNull();
});

/*
 * An organization behind on its payment keeps that status for a CopilotKit employee in it: their
 * own runs still go on, with no dialog and no banner, but the Plan row shows the failed payment and
 * gives an admin Update card, since the bill is the organization's and everyone else in it is
 * stopped.
 */
test("a CopilotKit employee in an organization whose payment failed can still send, and the Plan row shows the failed payment", async () => {
  plan = {
    required: true,
    status: "past_due",
    freeRunsUsedPercent: 100,
    freeRunsAllowance: 500,
    copilotKitEmployee: true,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: ADD_CARD,
  };
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: true,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  const sent: string[] = [];
  const view = open(
    <>
      <PlanBanner />
      <OrganizationSettingsPage />
      <Composer
        compact
        initialValue="Summarize this week's signups"
        onSubmit={(draft) => {
          sent.push(draft.text);
        }}
      />
    </>,
  );

  await view.findByText("Last payment failed");
  expect(
    view.getByRole("link", { name: "Update card" }).getAttribute("href"),
  ).toBe(ADD_CARD);
  for (let tries = 0; tries < 5; tries++) await settled();
  expect(dialog()).toBeNull();
  expect(document.querySelector('aside[aria-label="Plan"]')).toBeNull();

  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  expect(dialog()).toBeNull();
  await waitFor(() => expect(sent).toEqual(["Summarize this week's signups"]));
});

/*
 * Found on the end-to-end run: an employee who is an admin couldn't pay for coworkers who aren't
 * employees. The server sends them the payment page while their own plan stays free; the Plan row
 * offers Add a card, and nothing stops their own AI actions.
 */
test("a CopilotKit employee admin can add a card for the others from the Plan row, and still sends", async () => {
  plan = { ...employeeUsedUp(), addCardUrl: ADD_CARD };
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "acme",
        name: "Acme Research",
        role: "owner",
        active: true,
        personal: false,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  // Told once already, so only the page is on screen.
  rememberTrialUsedUpAnnounced("ana", ORG);
  const sent: string[] = [];
  const view = open(
    <>
      <PlanBanner />
      <OrganizationSettingsPage />
      <Composer
        compact
        initialValue="Summarize this week's signups"
        onSubmit={(draft) => {
          sent.push(draft.text);
        }}
      />
    </>,
  );

  const pay = await view.findByRole("link", { name: "Add a card" });
  expect(pay.getAttribute("href")).toBe(ADD_CARD);
  expect(view.container.textContent).toContain(
    "Everyone else in this organization needs a card added to keep their Bots running.",
  );
  expect(view.container.textContent).toContain(EMPLOYEE_LINE);
  expect(document.querySelector('aside[aria-label="Plan"]')).toBeNull();

  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  expect(dialog()).toBeNull();
  await waitFor(() => expect(sent).toEqual(["Summarize this week's signups"]));
});

test("the Plan row tells a CopilotKit employee past the cap their runs are free", async () => {
  plan = employeeUsedUp();
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: true,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  // Told once already, so only the row is on screen.
  rememberTrialUsedUpAnnounced("ana", ORG);
  const view = open(<OrganizationSettingsPage />);

  const bar = await view.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("100");
  expect(bar.textContent).toContain("100% used");
  await view.findByText(EMPLOYEE_LINE);
  expect(view.queryByRole("link", { name: "Add a card" })).toBeNull();
  expect(dialog()).toBeNull();
});

/** Runs still left on the free trial, `percent` of it used, as an admin or a member reads it. */
const runningLow = (
  percent: number,
  addCardUrl: string | null,
): OrganizationPlan => ({
  required: true,
  status: "free",
  freeRunsUsedPercent: percent,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl,
});

/** The quiet line under the message box. */
const trialNote = () => document.querySelector('[data-slot="trial-note"]');

/** The person's role in this organization, as the app read it. */
function signedInAs(role: string) {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    role,
  });
}

function composer() {
  return open(
    <Composer
      compact
      initialValue="Summarize this week's signups"
      onSubmit={() => {}}
    />,
  );
}

test("from 80% of the free trial used, a note under the message box says so, with the card for an admin", async () => {
  plan = runningLow(82, ADD_CARD);
  composer();
  await waitFor(() => expect(trialNote()).not.toBeNull());
  expect(trialNote()?.textContent).toBe(
    "82% of your free trial used · Add a card",
  );
  expect(trialNote()?.querySelector("a")?.getAttribute("href")).toBe(ADD_CARD);
  // A warning, not a stop.
  expect(dialog()).toBeNull();
});

test("a member's note says to ask an admin", async () => {
  plan = runningLow(90, null);
  signedInAs("member");
  composer();
  await waitFor(() => expect(trialNote()).not.toBeNull());
  expect(trialNote()?.textContent).toBe(
    "90% of your free trial used · Ask an admin to add a card",
  );
  expect(trialNote()?.querySelector("a")).toBeNull();
});

test("an admin the server sent no way to add a card yet is told what happens at 100%", async () => {
  plan = runningLow(85, null);
  composer();
  await waitFor(() => expect(trialNote()).not.toBeNull());
  expect(trialNote()?.textContent).toBe(
    "85% of your free trial used · At 100%, Bots pause until a card is added",
  );
});

test("no note under 80%, past the trial, or for a CopilotKit employee", async () => {
  for (const [what, next] of [
    ["79% used", runningLow(79, ADD_CARD)],
    ["used up", usedUp(true)],
    ["employee", { ...runningLow(95, null), copilotKitEmployee: true }],
  ] as const) {
    plan = next;
    queryClient.removeQueries({ queryKey: planKeys.all });
    rememberTrialUsedUpAnnounced("ana", ORG);
    composer();
    await settled();
    expect(trialNote(), what).toBeNull();
    cleanup();
  }
});

test("the Plan row says what happens at 100%, and from 80% offers the card beside the bar", async () => {
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: true,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  plan = runningLow(42, null);
  const early = open(<OrganizationSettingsPage />);
  await early.findByRole("progressbar");
  await early.findByText(
    "When it's used up, Bots pause until a card is added.",
  );
  expect(early.queryByRole("link", { name: "Add a card" })).toBeNull();
  cleanup();

  queryClient.removeQueries({ queryKey: planKeys.all });
  plan = runningLow(86, ADD_CARD);
  const late = open(<OrganizationSettingsPage />);
  const bar = await late.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("86");
  const pay = await late.findByRole("link", { name: "Add a card" });
  expect(pay.getAttribute("href")).toBe(ADD_CARD);
  expect(dialog()).toBeNull();
});

/** The organization's page as its owner sees it, at the address `search` brings them back to. */
async function ownersPage(answer: Partial<OrganizationPlan>, search = "") {
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 90,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
    ...answer,
  };
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: true,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  window.history.replaceState(null, "", `/settings/organization${search}`);
  const view = open(<OrganizationSettingsPage />);
  await view.findByText("Pricing");
  return view;
}

const BILLING = `/api/auth/hosted/billing?organizationId=${ORG}`;
/** The payment page's link, told to come back to the organization's settings. */
const billingBack = `${BILLING}&returnTo=${encodeURIComponent("http://openbot.invalid/settings/organization")}`;

test("an owner adds a card before one is needed, and with one saved nothing says Bots will pause", async () => {
  const none = await ownersPage({ cardOnFile: false, billingUrl: BILLING });
  const add = none.getByRole("link", { name: "Add a card" });
  expect(add.getAttribute("href")).toBe(billingBack);
  // What saving it leads to, before they do: whose free runs start the plan, and the price.
  const row = () => add.closest('[data-slot="item"]')?.textContent ?? "";
  expect(row()).toContain("somebody here uses up their own free Bot runs");
  await waitFor(() =>
    expect(row()).toContain("Your 7 seats cost $71.50 a month, before tax."),
  );
  expect(none.container.textContent).toContain("Bots pause until a card");
  cleanup();

  await queryClient.invalidateQueries({ queryKey: planKeys.all });
  queryClient.removeQueries({ queryKey: planKeys.all });
  const saved = await ownersPage({ cardOnFile: true, billingUrl: BILLING });
  expect(
    saved.getByRole("link", { name: "Change card" }).getAttribute("href"),
  ).toBe(billingBack);
  expect(saved.queryByRole("link", { name: "Add a card" })).toBeNull();
  expect(saved.container.textContent).not.toMatch(/pause/);
});

test("a missing billing address is asked for beside a saved card, and a payment page that didn't open says so", async () => {
  const view = await ownersPage(
    {
      status: "active",
      cardOnFile: true,
      billingUrl: BILLING,
      billingAddressNeeded: true,
    },
    "?planCheckout=unavailable",
  );
  expect(
    view.getByRole("link", { name: "Add address" }).getAttribute("href"),
  ).toBe(billingBack);
  expect(view.getByRole("alert").textContent).toContain("payment page");
});

test("an admin whose organization is too big to buy the plan is sent to sales, wherever they come back to", async () => {
  const sales = "mailto:sales@copilotkit.ai";
  const linkTo = (view: ReturnType<typeof open>) =>
    view.getByRole("link", { name: "Contact Sales" }).getAttribute("href");
  const settings = await ownersPage(
    { status: "active", cardOnFile: false, billingUrl: BILLING },
    "?planCheckout=contact-sales",
  );
  expect(linkTo(settings)).toBe(sales);
  cleanup();

  // From the bar they come back to OpenBot's front page.
  queryClient.removeQueries({ queryKey: planKeys.all });
  plan = { ...usedUp(true), cardOnFile: false, billingUrl: BILLING };
  await planRead();
  const bar = open(<PlanBanner />);
  await opened();
  await dismiss();
  await waitFor(() => expect(linkTo(bar)).toBe(sales));
  const inBar = within(bar.getByRole("complementary", { name: "Plan" }));
  expect(inBar.queryByRole("link", { name: "Add a card" })).toBeNull();
});

test("a payment page that will never open by trying again says what to do instead, wherever they come back to", async () => {
  for (const [reason, says, writesTo] of [
    ["refused", "payment page", "mailto:sales@copilotkit.ai"],
    ["admins-only", "owner or an admin", null],
  ] as const) {
    const mail = (scope: ReturnType<typeof within>) =>
      scope.queryByRole("link", { name: /@/ })?.getAttribute("href") ?? null;
    queryClient.removeQueries({ queryKey: planKeys.all });
    const settings = await ownersPage(
      { status: "active", cardOnFile: true, billingUrl: BILLING },
      `?planCheckout=${reason}`,
    );
    const alert = settings.getByRole("alert");
    expect(alert.textContent).toContain(says);
    expect(alert.textContent).not.toMatch(/try again/i);
    expect(mail(within(alert)), reason).toBe(writesTo);
    cleanup();

    // From the bar they come back to OpenBot's front page, where pressing the same again won't help.
    queryClient.removeQueries({ queryKey: planKeys.all });
    plan = { ...usedUp(true), cardOnFile: false, billingUrl: BILLING };
    await planRead();
    const bar = open(<PlanBanner />);
    await opened();
    await dismiss();
    const inBar = within(bar.getByRole("complementary", { name: "Plan" }));
    expect(inBar.getByRole("status").textContent).toContain(says);
    expect(mail(inBar), reason).toBe(writesTo);
    expect(inBar.queryByRole("link", { name: "Add a card" })).toBeNull();
    cleanup();
    hideCardNeeded();
    forgetTrialUsedUpAnnounced();
  }
});

test("an organization that buys each seat first sees no card row, and one button while a card is needed", async () => {
  // Sent back with a payment page's word in the address, too: it is about a page this one never opens.
  const bought = await ownersPage(
    { status: "active" },
    "?planCheckout=unavailable",
  );
  expect(bought.queryByRole("link", { name: /card/i })).toBeNull();
  expect(bought.queryByRole("alert")).toBeNull();
  for (const row of ["Invoices", "Cancel plan", "Keep plan"])
    expect(bought.queryByText(row), row).toBeNull();
  cleanup();

  // No tax is added there, and none is named, also in the dialog that stops an action.
  queryClient.removeQueries({ queryKey: planKeys.all });
  const stopped = async (
    answer: Partial<OrganizationPlan>,
    says: string,
    admin = true,
  ) => {
    queryClient.removeQueries({ queryKey: planKeys.all });
    plan = { ...usedUp(admin), ...answer };
    await planRead();
    open(<PlanBanner />);
    await act(async () => {
      stopIfNeedsCard();
    });
    await opened();
    await waitFor(() => expect(dialog()?.textContent).toContain(says));
    const said = dialog()?.textContent ?? "";
    cleanup();
    hideCardNeeded();
    return said;
  };
  expect(await stopped({}, "$5 per member a month")).not.toMatch(
    /before tax|adds a seat/,
  );
  expect(priceReads).toBe(0);
  // With a card that can be saved, the whole amount, and what the next seat adds, as the server says.
  const paysByCard = { cardOnFile: false, billingUrl: BILLING };
  const total = await stopped(paysByCard, "$71.50 a month, before tax");
  expect(total).toContain("Covers everyone in Ana's organization: 7 seats");
  expect(total).toContain("Inviting somebody adds a seat: $13 more a month");
  expect(total).not.toContain("$5");
  expect(total).toContain("You've used all 500 of your own free Bot runs");
  // Couldn't be read: no amount is made up, and the card can still be added.
  price = "unreachable";
  expect(await stopped(paysByCard, "The payment page says")).not.toContain("$");
  // What the organization pays is for its owner and admins.
  price = SEVEN_SEATS;
  priceReads = 0;
  expect(
    await stopped(
      { cardOnFile: false, billingUrl: null },
      "Ask an admin",
      false,
    ),
  ).not.toContain("$");
  expect(priceReads).toBe(0);

  queryClient.removeQueries({ queryKey: planKeys.all });
  const needed = await ownersPage({
    status: "none",
    addCardUrl: ADD_CARD,
    cardOnFile: false,
    billingUrl: BILLING,
  });
  expect(
    needed
      .getAllByRole("link", { name: "Add a card" })
      .map((link) => link.getAttribute("href")),
  ).toEqual([ADD_CARD]);
});

const cost = () =>
  document.querySelector('[data-slot="invite-seat-cost"]')?.textContent;
/** The Invite dialog open on the organization's page, with an address typed. */
async function inviting(answer: Partial<OrganizationPlan>) {
  queryClient.removeQueries({ queryKey: planKeys.all });
  const view = await ownersPage(answer);
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: /^Invite/ }));
  });
  await opened();
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Email"), "new@example.com");
  const press = () =>
    [...(dialog()?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Invite",
    ) as HTMLButtonElement;
  return { view, press };
}
const ON_PLAN = { status: "active", cardOnFile: true, billingUrl: BILLING };

test("the Invite dialog says what this seat adds and the new total, only where a saved card can add it", async () => {
  await inviting(ON_PLAN);
  await waitFor(() =>
    expect(cost()).toContain("This adds a seat: $13 a month, before tax."),
  );
  expect(cost()).toContain("from $71.50 to $84.50 a month");
  cleanup();

  await inviting({ cardOnFile: true, billingUrl: BILLING });
  await waitFor(() =>
    expect(cost()).toContain(
      "This adds a seat: $13 a month, before tax, once your paid plan starts.",
    ),
  );
  cleanup();

  // Past the seats that have a price, nothing is added, and nothing says "$0".
  price = { ...SEVEN_SEATS, nextSeatCents: 0 };
  await inviting(ON_PLAN);
  await waitFor(() => expect(cost()).toContain("nothing to your bill"));
  cleanup();

  // Paying seat by seat: the server's refusal says the price, and nothing is said before it.
  priceReads = 0;
  await inviting({ status: "active" });
  expect(cost()).toBeUndefined();
  expect(priceReads).toBe(0);
});

test("nobody can invite before the seat's price is shown, also when somebody joined since it was last read", async () => {
  let answer = () => {};
  const { press, view } = await inviting(ON_PLAN);
  await waitFor(() => expect(cost()).toContain("$13 a month"));
  expect(press().disabled).toBe(false);
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  });
  await settled();

  // The price moved. The next opening waits for the new one, and never shows the old.
  price = { seats: 8, monthlyCents: 8450, nextSeatCents: 700 };
  priceHeld = new Promise((resolve) => {
    answer = resolve;
  });
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: /^Invite/ }));
  });
  await opened();
  await userEvent
    .setup({ document })
    .type(view.getByLabelText("Email"), "new@example.com");
  expect(cost()).not.toContain("$");
  expect(press().disabled).toBe(true);
  await act(async () => {
    fireEvent.submit(dialog()?.querySelector("form") as HTMLFormElement);
  });
  expect(writes).toEqual([]);
  await act(async () => answer());
  await waitFor(() => expect(cost()).toContain("$7 a month"));
  expect(press().disabled).toBe(false);
});

test("a seat whose price can't be read says so, and inviting still works", async () => {
  price = "unreachable";
  const { press } = await inviting(ON_PLAN);
  await waitFor(() => expect(cost()).toContain("couldn't check what it costs"));
  expect(press().disabled).toBe(false);
});
