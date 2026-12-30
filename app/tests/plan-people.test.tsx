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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import type {
  OrganizationPlan,
  OrganizationPlanPerson,
} from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import {
  forgetCardNeededRefusal,
  forgetTrialUsedUpAnnounced,
  hideCardNeeded,
  rememberTrialUsedUpAnnounced,
} from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The people the plan names, where the app shows them (Atai's asks 1 and 2): a member whose Bots
 * can't run is told which owners and admins can add the card, each with an address to write to; an
 * owner or an admin is told which members wait on it, with Add a card, even while their own runs go
 * on. Who gets which list is the server's to decide (organization-plan.integration.test.ts on the
 * server holds that to the organization's own people); here the app's own screens draw what it sends,
 * through the app's query client, against a server answering at the API's own addresses.
 */

const ORG = "org_acme";
const ADD_CARD = `/api/auth/hosted/checkout?organizationId=${ORG}`;
const PLAN_PATH = `/api/v2/organizations/${ORG}/plan`;

let plan: OrganizationPlan;
const reads: string[] = [];

const dana: OrganizationPlanPerson = {
  id: "dana",
  email: "dana@acme.test",
  name: "Dana Reyes",
  image: null,
  role: "owner",
};
const sam: OrganizationPlanPerson = {
  id: "sam",
  email: "sam@acme.test",
  name: "Sam Ortiz",
  image: null,
  role: "admin",
};
const bo: OrganizationPlanPerson = {
  id: "bo",
  email: "bo@acme.test",
  name: "Bo Park",
  image: null,
  role: "member",
};
const cy: OrganizationPlanPerson = {
  id: "cy",
  email: "cy@acme.test",
  name: null,
  image: null,
  role: "member",
};

function signedInAs(role: "owner" | "admin" | "member") {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@acme.test",
    name: "Me",
    role,
  });
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "acme",
        name: "Acme",
        role,
        active: true,
        personal: false,
      },
    ],
    canCreate: true,
    currentId: ORG,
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
  reads.length = 0;
  setCurrentOrganization(ORG);
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      reads.push(`${url.pathname}${url.search}`);
      if (url.pathname === PLAN_PATH) return Response.json(plan);
      // Every list a screen here reads, empty.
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

const dialog = () => document.querySelector('[role="dialog"]');

/** The section under the plan that a title heads, as its rows read. */
function sectionNamed(view: ReturnType<typeof render>, title: string) {
  const section = view.getByText(title).closest("section");
  if (!section) throw new Error(`No section titled ${title}`);
  return section as HTMLElement;
}

const usedUpMember = (): OrganizationPlan => ({
  required: true,
  status: "none",
  freeRunsUsedPercent: 100,
  freeRunsAllowance: 500,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  admins: [dana, sam],
});

test("a held-back member's dialog names the admins the plan sends, each a link to write to them, without reading the members list", async () => {
  signedInAs("member");
  plan = usedUpMember();
  open(null);
  for (let tries = 0; tries < 40 && !dialog(); tries++)
    await act(() => new Promise((done) => setTimeout(done, 50)));
  await waitFor(() =>
    expect(
      dialog()?.querySelector('[data-slot="admins-to-ask"]'),
    ).not.toBeNull(),
  );
  const ask = dialog()?.querySelector(
    '[data-slot="admins-to-ask"]',
  ) as HTMLElement;
  const links = within(ask).getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    "dana@acme.test",
    "sam@acme.test",
  ]);
  expect(links[0]?.getAttribute("href")).toMatch(
    /^mailto:dana@acme\.test\?subject=/,
  );
  expect(ask.textContent).toContain("Dana Reyes");
  expect(ask.textContent).toContain("Owner");
  // The plan already named them: no members list read for it.
  expect(reads.some((read) => read.includes("/members"))).toBe(false);
});

test("on the Organization page a held-back member sees who can add the card, with their addresses", async () => {
  signedInAs("member");
  // Told once already, so the dialog doesn't open over the page.
  rememberTrialUsedUpAnnounced("me", ORG);
  plan = usedUpMember();
  const view = open(<OrganizationSettingsPage />);

  await view.findByText("Who can add a card");
  const section = sectionNamed(view, "Who can add a card");
  const links = within(section).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    expect.stringMatching(/^mailto:dana@acme\.test\?/),
    expect.stringMatching(/^mailto:sam@acme\.test\?/),
  ]);
  expect(section.textContent).toContain("Dana Reyes");
  expect(section.textContent).toContain("Sam Ortiz");
  // Nothing a member can pay with, and never another member's standing.
  expect(
    within(section).queryByRole("link", { name: "Add a card" }),
  ).toBeNull();
  expect(view.queryByText("Can't run Bots")).toBeNull();
});

test("on the Organization page an admin whose runs go on sees every member who waits, how many, and Add a card", async () => {
  signedInAs("admin");
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 12,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: ADD_CARD,
    heldBack: [bo, cy],
    heldBackCount: 3,
  };
  const view = open(<OrganizationSettingsPage />);

  await view.findByText("Can't run Bots");
  const section = sectionNamed(view, "Can't run Bots");
  expect(section.textContent).toContain("Bo Park");
  expect(section.textContent).toContain("bo@acme.test");
  // No name chosen yet: the address names them.
  expect(section.textContent).toContain("cy@acme.test");
  // The count is everyone who waits, past the names sent.
  expect(section.textContent).toContain("3");
  expect(section.textContent).toContain("And 1 more");
  expect(
    within(section)
      .getByRole("link", { name: "Add a card" })
      .getAttribute("href"),
  ).toBe(ADD_CARD);
  expect(view.queryByText("Who can add a card")).toBeNull();
});

test("an admin whose last card was declined reads it in the dialog and on the Organization page", async () => {
  signedInAs("admin");
  plan = {
    ...usedUpMember(),
    admins: undefined,
    addCardUrl: ADD_CARD,
    billingUrl: "/api/auth/hosted/billing",
    cardOnFile: false,
    cardDeclined: true,
    heldBack: [],
    heldBackCount: 0,
  };
  const view = open(<OrganizationSettingsPage />);
  await waitFor(() => expect(dialog()).not.toBeNull());
  const told = within(dialog() as HTMLElement);
  await waitFor(() =>
    expect(told.getByRole("heading").textContent).toBe(
      "Your last card was declined",
    ),
  );
  expect(
    told.getByRole("link", { name: "Add a card" }).getAttribute("href"),
  ).toBe(ADD_CARD);
  // The free trial isn't why Bots stopped, so its full bar isn't there.
  expect(told.queryByRole("progressbar")).toBeNull();
  const row = view
    .getByText("Plan", { exact: true })
    .closest("[data-slot=item]");
  expect(row?.textContent).toContain("Your last card was declined");
});

test("nobody waiting, or a plan that names nobody, adds nothing to the Organization page", async () => {
  signedInAs("admin");
  plan = {
    required: true,
    status: "free",
    freeRunsUsedPercent: 12,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
    heldBack: [],
    heldBackCount: 0,
  };
  const view = open(<OrganizationSettingsPage />);
  await view.findByText("Plan");
  expect(view.queryByText("Can't run Bots")).toBeNull();
  cleanup();

  // A server from before these fields: a held-back member reads the page as before.
  queryClient.clear();
  signedInAs("member");
  rememberTrialUsedUpAnnounced("me", ORG);
  plan = { ...usedUpMember(), admins: undefined };
  const older = open(<OrganizationSettingsPage />);
  await older.findByText("Plan");
  expect(older.queryByText("Who can add a card")).toBeNull();
});
