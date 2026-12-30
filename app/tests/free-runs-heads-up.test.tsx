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
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { Composer } from "@/components/channels/composer/composer";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { FreeRunsHeadsUpDialog } from "@/components/plan/free-runs-heads-up-dialog";
import type { OrganizationPlan } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import {
  cardNeededShown,
  forgetCardNeededRefusal,
  forgetTrialUsedUpAnnounced,
  hideCardNeeded,
} from "@/lib/plan/card-needed";
import {
  forgetHeadsUpSeen,
  HEADS_UP_READ_EVERY_MS,
  headsUpMarks,
  markHeadsUpSeen,
} from "@/lib/plan/heads-up";
import { planKeys, stopIfNeedsCard } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The friendly heads-ups before a person's free Bot runs are used up on OpenBot Cloud, where the
 * person meets them: one dialog at 100 runs to go and one at 50, each once, each closed for good, a
 * pricing link that opens in a new tab and no price; the Plan row in Settings showing the count; and
 * nothing at all where no plan is required. Nothing they do stops a Bot.
 *
 * The app's own screens and its one query client, against a server answering at the API's
 * addresses: the plan read (getOrganizationPlan) with the count the server bills by, as the spec
 * words it, and every write recorded.
 */

const ORG = "org_ana";
const PLAN_PATH = `/api/v2/organizations/${ORG}/plan`;
const PRICING = "https://open.bot/pricing";

let plan: OrganizationPlan;
let role: "owner" | "member" = "owner";
const writes: string[] = [];
let planReads = 0;

/** On the free runs with `used` of 500 gone, as the server answers it. */
const free = (used: number, limit = 500): OrganizationPlan => ({
  required: true,
  status: "free",
  freeRunsUsedPercent: Math.floor((used * 100) / limit),
  freeRunsUsed: used,
  freeRunsLimit: limit,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
});

/** Ana, signed in, as the app has read her before any screen draws. */
function signedIn() {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    role,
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
  forgetHeadsUpSeen();
  forgetTrialUsedUpAnnounced();
  forgetCardNeededRefusal();
  hideCardNeeded();
  writes.length = 0;
  planReads = 0;
  role = "owner";
  setCurrentOrganization(ORG);
  signedIn();
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        writes.push(`${method} ${url.pathname}`);
        return Response.json({ queued: true }, { status: 202 });
      }
      if (url.pathname === PLAN_PATH) {
        planReads += 1;
        return Response.json(plan);
      }
      return Response.json({
        members: [],
        bots: [],
        invitations: [],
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

/** A screen of the app with the dialogs the signed-in layout mounts beside it. */
function open(screen: ReactNode = null) {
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
            <FreeRunsHeadsUpDialog />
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

/** The page loaded again: nothing kept in the page, what the browser stores kept. */
function reload(screen: ReactNode = null) {
  cleanup();
  queryClient.clear();
  forgetHeadsUpSeen("page");
  signedIn();
  return open(screen);
}

const headsUp = () =>
  document.querySelector('[data-slot="free-runs-heads-up"]');

async function settled() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 50));
  });
}

/** Lets the plan read answer and anything it opens finish opening. */
async function readAnswered() {
  for (let tries = 0; tries < 10; tries++) await settled();
}

/** The plan read again while the page stays open, as the dialog's own interval does. */
async function readAgain() {
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: planKeys.all });
  });
  await readAnswered();
}

async function gotIt(view: ReturnType<typeof open>) {
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Got it" }));
  });
  await settled();
  expect(headsUp()).toBeNull();
}

test("the marks come from the limit the server sends: 400 and 450 of 500", () => {
  expect(headsUpMarks(500)).toEqual([400, 450]);
  expect(headsUpMarks(1000)).toEqual([900, 950]);
  // A small allowance keeps only the marks that fall inside it.
  expect(headsUpMarks(80)).toEqual([30]);
  expect(headsUpMarks(40)).toEqual([]);
});

test("nothing at 399; at 400 the first heads-up, once; at 450 the second; each closed for good", async () => {
  plan = free(399);
  const view = open();
  await readAnswered();
  expect(headsUp()).toBeNull();

  // The count reaches 400 while the page is open.
  plan = free(400);
  await readAgain();
  expect(headsUp()).not.toBeNull();
  const first = headsUp()?.textContent ?? "";
  expect(first).toContain("You've used 400 of your 500 free Bot runs");
  expect(first).toContain(
    "Your Bots keep running as usual. When you reach 500, you'll be asked to set up billing.",
  );
  expect(first).toContain("400 of 500 Bot runs used");
  // No price anywhere.
  expect(first).not.toMatch(/\$|per member|a month/);
  const bar = headsUp()?.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute("aria-valuenow")).toBe("80");
  // The pricing page, in a new tab.
  const pricing = view.getByRole("link", { name: "See pricing" });
  expect(pricing.getAttribute("href")).toBe(PRICING);
  expect(pricing.getAttribute("target")).toBe("_blank");
  expect(pricing.getAttribute("rel")).toBe("noopener noreferrer");
  await gotIt(view);

  // Read again, and loaded again: closed is closed.
  plan = free(412);
  await readAgain();
  expect(headsUp()).toBeNull();
  reload();
  await readAnswered();
  expect(headsUp()).toBeNull();

  // 450: the second, just so you know.
  plan = free(450);
  const later = reload();
  await readAnswered();
  expect(headsUp()).not.toBeNull();
  const second = headsUp()?.textContent ?? "";
  expect(second).toContain("50 free Bot runs left");
  expect(second).toContain(
    "Just so you know, at 500 you'll be asked to set up billing. Until then, nothing changes and your Bots keep running.",
  );
  expect(second).not.toMatch(/\$|per member|a month/);
  // Escape closes it as Got it does.
  await act(async () => {
    fireEvent.keyDown(headsUp() as Element, { key: "Escape" });
  });
  await settled();
  expect(headsUp()).toBeNull();
  expect(later.container).toBeDefined();

  plan = free(499);
  reload();
  await readAnswered();
  expect(headsUp()).toBeNull();
  // Not a single write: it only reads.
  expect(writes).toEqual([]);
});

test("passing both marks between two reads opens only the later one, and the earlier never after", async () => {
  plan = free(380);
  const view = open();
  await readAnswered();
  expect(headsUp()).toBeNull();
  plan = free(461);
  await readAgain();
  expect(headsUp()?.textContent).toContain("39 free Bot runs left");
  await gotIt(view);
  plan = free(470);
  reload();
  await readAnswered();
  expect(headsUp()).toBeNull();
});

test("a member is told an admin will set up billing", async () => {
  role = "member";
  signedIn();
  plan = free(400);
  open();
  await readAnswered();
  expect(headsUp()?.textContent).toContain(
    "When you reach 500, an admin will need to set up billing to keep them running.",
  );
  cleanup();
  forgetHeadsUpSeen();
  plan = free(455);
  reload();
  await readAnswered();
  expect(headsUp()?.textContent).toContain(
    "Just so you know, at 500 an admin will need to set up billing to keep your Bots running. Until then, nothing changes.",
  );
});

test("nothing where no plan is required, on the plan, for an employee, or from a server with no count", async () => {
  const nowhere: [string, OrganizationPlan][] = [
    // Every self-hosted OpenBot, OpenBot Desktop's own, and the personal edition.
    [
      "not required",
      {
        required: false,
        status: "not_required",
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: null,
      },
    ],
    [
      "on the plan",
      {
        required: true,
        status: "active",
        trialEndsAt: null,
        renewsAt: "2026-12-20T12:00:00Z",
        addCardUrl: null,
      },
    ],
    ["a CopilotKit employee", { ...free(460), copilotKitEmployee: true }],
    [
      "a server from before the count",
      {
        required: true,
        status: "free",
        freeRunsUsedPercent: 92,
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: null,
      },
    ],
  ];
  for (const [where, answer] of nowhere) {
    plan = answer;
    reload();
    await readAnswered();
    expect(headsUp(), where).toBeNull();
  }
});

test("the plan is read again every minute only while a heads-up could be due", async () => {
  plan = {
    required: false,
    status: "not_required",
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
  };
  open();
  await readAnswered();
  const interval = () => {
    const query = queryClient
      .getQueryCache()
      .find({ queryKey: planKeys.current() });
    const options = query?.observers
      .map((observer) => observer.options.refetchInterval)
      .find((each) => typeof each === "function");
    if (typeof options !== "function") throw new Error("no interval");
    return options(query as never);
  };
  expect(interval()).toBe(false);
  plan = free(120);
  await readAgain();
  expect(interval()).toBe(HEADS_UP_READ_EVERY_MS);
  plan = { ...free(500), status: "none", freeRunsAllowance: 500 };
  await readAgain();
  expect(interval()).toBe(false);
  expect(planReads).toBeGreaterThan(0);
});

test("it stops nothing: at 460 with the heads-up up, a message still sends", async () => {
  plan = free(460);
  const sent: string[] = [];
  const view = open(
    <Composer
      compact
      initialValue="Summarize this week's signups"
      onSubmit={(draft) => {
        sent.push(draft.text);
      }}
    />,
  );
  await readAnswered();
  expect(headsUp()).not.toBeNull();
  // The check in front of every AI action lets it through.
  expect(stopIfNeedsCard()).toBe(false);
  expect(cardNeededShown()).toBe(false);
  await gotIt(view);
  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  await settled();
  expect(sent).toEqual(["Summarize this week's signups"]);
  expect(cardNeededShown()).toBe(false);
});

test("Settings shows the count the server bills by, and a Pricing row that opens a new tab", async () => {
  plan = free(412);
  // Closed already, so the settings screen is what's on show.
  markHeadsUpSeen("ana", 400, 500);
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "ana",
        name: "Ana's organization",
        role: "owner",
        active: true,
        personal: false,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  const view = open(<OrganizationSettingsPage />);
  const bar = await view.findByRole("progressbar");
  await readAnswered();
  expect(headsUp()).toBeNull();
  expect(bar.textContent).toContain("Free trial");
  expect(bar.textContent).toContain("412 of 500 Bot runs used");
  expect(bar.getAttribute("aria-valuenow")).toBe("82");
  const pricing = view.getByRole("link", { name: /Pricing/ });
  expect(pricing.getAttribute("href")).toBe(PRICING);
  expect(pricing.getAttribute("target")).toBe("_blank");
  expect(pricing.getAttribute("rel")).toBe("noopener noreferrer");
  expect(pricing.textContent).toContain(
    "See what OpenBot costs once your free Bot runs are used.",
  );
  cleanup();

  // One that pays with a saved card, or whose payment failed, has no free runs left to speak of. One that
  // buys its seats first reads what it always has.
  for (const [status, byCard] of [
    ["active", true],
    ["past_due", true],
    ["active", false],
  ] as const) {
    plan = {
      required: true,
      status,
      trialEndsAt: null,
      renewsAt: null,
      addCardUrl: null,
      ...(byCard ? { cardOnFile: true } : {}),
    };
    await queryClient.invalidateQueries({ queryKey: planKeys.all });
    const paying = open(<OrganizationSettingsPage />);
    await readAnswered();
    const row = await paying.findByRole("link", { name: /Pricing/ });
    expect(row.textContent?.includes("free Bot runs")).toBe(!byCard);
    cleanup();
  }

  // No plan required: no Plan row and no Pricing row.
  plan = {
    required: false,
    status: "not_required",
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
  };
  await queryClient.invalidateQueries({ queryKey: planKeys.all });
  const selfHosted = open(<OrganizationSettingsPage />);
  await readAnswered();
  expect(selfHosted.queryByRole("progressbar")).toBeNull();
  expect(selfHosted.queryByRole("link", { name: /Pricing/ })).toBeNull();
});
