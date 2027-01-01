import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import type * as React from "react";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { OrganizationPage } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { browserKeys } from "@/lib/browser/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { learningKeys } from "@/lib/learning/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { type Skill, skillKeys } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { Route as BrowserRoute } from "@/routes/_authed/_app/browser";
import { Route as SkillsRoute } from "@/routes/_authed/_app/skills";
import { Route as AdminOverviewRoute } from "@/routes/_authed/admin/index";
import { Route as AdminLearningRoute } from "@/routes/_authed/admin/learning";
import { settleReactWork } from "./settle-react-work";

/*
 * Learning exists only where the server says the organization has it: `learning` on the deployment,
 * answered in the organization the person works in. Where it says false, every one of Learning's
 * screens, rows and links is gone, exactly as if there were none: Admin lists no Automatic learning,
 * its address and Teach a Bot's land elsewhere, and Skills lists only the skills the person wrote.
 * Where it says true, or says nothing (a server older than it), everything is as it was.
 *
 * The answer is the server's, read through the real request at the API's address, per organization:
 * on OpenBot Cloud one organization has Learning and the next one doesn't.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * What each organization's `deployment` says about Learning: absent where it is `undefined`, and no
 * answer at all where it is `"unreadable"` (the server failed to say).
 */
type Answers = Record<string, boolean | undefined | "unreadable">;

const originalFetch = global.fetch;
let requested: string[];
/** The organizations served, so every test can check it was never asked in another one. */
let served: string[] = [];

/**
 * The server: each organization's deployment at its address, and the person's organizations, the one
 * they work in marked active, as the real server lists them. Without that list the app reads this as
 * an OpenBot that keeps one organization and moves the window to it (`ownOrganizations`), and every
 * answer after that is another organization's.
 */
function serve(answers: Answers) {
  served = Object.keys(answers);
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    const path = new URL(url, "http://openbot.invalid").pathname;
    if (path === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: Object.keys(answers).map((id) => ({
          id,
          slug: id,
          name: id,
          role: "admin",
          active: id === currentOrganizationId(),
          personal: false,
        })),
        canCreate: false,
        nextCursor: null,
      } satisfies OrganizationPage);
    const match = /\/api\/v2\/organizations\/([^/]+)\/deployment$/.exec(path);
    if (match?.[1] && match[1] in answers) {
      const learning = answers[match[1]];
      if (learning === "unreadable")
        return Response.json(
          { detail: "Something went wrong." },
          { status: 500 },
        );
      return Response.json({
        edition: "team",
        generativeUi: true,
        api: ["v2"],
        ...(learning === undefined ? {} : { learning }),
      });
    }
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  requested = [];
  // What a test puts in the cache stays as put; what it doesn't is asked of the server.
  queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  });
  // What the deployment can do, as every screen reads it: known already, the same in every organization.
  queryClient.setQueryDefaults(deploymentKeys.capabilities(), {
    staleTime: Number.POSITIVE_INFINITY,
  });
});

afterEach(() => {
  global.fetch = originalFetch;
  queryClient.setQueryDefaults(deploymentKeys.capabilities(), {});
  queryClient.setDefaultOptions({});
  queryClient.clear();
  setCurrentOrganization(undefined);
  // Every request was in an organization the test serves: the window was never moved to another.
  const elsewhere = requested.filter((url) => {
    const asked = /\/api\/v2\/organizations\/([^/]+)\//.exec(url)?.[1];
    return asked !== undefined && !served.includes(asked);
  });
  expect(elsewhere).toEqual([]);
});

function capabilities() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
}

/** Signed in to `organization` as an admin, with that organization's answers already in hand. */
function signedIn(organization: string) {
  setCurrentOrganization(organization);
  capabilities();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "admin",
  });
}

async function draw(page: () => React.ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const overview = AdminOverviewRoute.options.component as () => React.ReactNode;

/** Every link the page has to Admin's Automatic learning. */
const learningLinks = (view: ReturnType<typeof render>) =>
  view
    .queryAllByRole("link")
    .filter((link) => link.getAttribute("href") === "/admin/learning");

/** What a route's guard decided: where it sent the person, or undefined where it let them in. */
async function guard(route: { options: { beforeLoad?: unknown } }) {
  const beforeLoad = route.options.beforeLoad as
    | ((match: unknown) => unknown)
    | undefined;
  const thrown = await Promise.resolve(
    beforeLoad?.({ context: { queryClient } }),
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  return isRedirect(thrown)
    ? (thrown as { options: { to: string } }).options.to
    : undefined;
}

describe("an organization without Learning", () => {
  test("Admin lists no Automatic learning, its address goes to the overview, and Teach a Bot's to Skills", async () => {
    serve({ acme: false });
    signedIn("acme");
    const view = await draw(overview);
    // The rest of Admin is there, its Skills group with it, so nothing stands empty.
    const people = await view.findByRole("link", { name: /^People/ });
    expect(people.getAttribute("href")).toBe("/admin/people");
    expect(view.getByRole("link", { name: /^Skills/ })).toBeTruthy();
    await waitFor(() => expect(learningLinks(view)).toEqual([]));
    for (const heading of view.queryAllByRole("heading", { level: 2 }))
      expect(
        within(heading.closest("section") as HTMLElement).queryAllByRole("link")
          .length,
      ).toBeGreaterThan(0);

    expect(await guard(AdminLearningRoute)).toBe("/admin");
    expect(await guard(BrowserRoute)).toBe("/skills");
  });
});

/*
 * Learning is paid for: an answer that couldn't be read is no, as a feature flag's default is where
 * the flag can't be evaluated. Nothing of it is drawn, and its addresses land elsewhere, until the
 * server has said yes.
 */
describe("an organization whose answer on Learning couldn't be read", () => {
  test("Admin lists no Automatic learning, and neither address opens", async () => {
    serve({ acme: "unreadable" });
    signedIn("acme");
    const view = await draw(overview);
    await view.findByRole("link", { name: /^People/ });
    await settleReactWork();
    expect(learningLinks(view)).toHaveLength(0);
    expect(await guard(AdminLearningRoute)).toBe("/admin");
    expect(await guard(BrowserRoute)).toBe("/skills");
  });

  test("Skills lists nothing of Learning", async () => {
    serve({ acme: "unreadable" });
    signedIn("acme");
    const view = await skillsPage();
    await view.findByRole("heading", { level: 1, name: "Plugins" });
    await settleReactWork();
    expect(view.queryByRole("heading", { name: "Learning" })).toBeNull();
    expect(
      view
        .queryAllByRole("link")
        .filter((link) => link.getAttribute("href") === "/browser"),
    ).toEqual([]);
    expect(
      view
        .queryAllByRole("button")
        .filter((button) => button.hasAttribute("aria-pressed")),
    ).toEqual([]);
  });
});

describe("an organization with Learning, or a server that doesn't say", () => {
  test.each([
    ["says true", true],
    ["says nothing", undefined],
  ])(
    "Admin lists Automatic learning and both pages open, where the server %s",
    async (_, learning) => {
      serve({ acme: learning });
      signedIn("acme");
      const view = await draw(overview);
      await view.findByRole("link", { name: /^People/ });
      await settleReactWork();
      expect(learningLinks(view)).toHaveLength(1);
      expect(await guard(AdminLearningRoute)).toBeUndefined();
      expect(await guard(BrowserRoute)).toBeUndefined();
    },
  );
});

test("the answer is each organization's own: switching to one without Learning takes it away", async () => {
  serve({ with: true, without: false });
  signedIn("with");
  const first = await draw(overview);
  await first.findByRole("link", { name: /^People/ });
  await settleReactWork();
  expect(learningLinks(first)).toHaveLength(1);
  first.unmount();

  signedIn("without");
  const second = await draw(overview);
  await second.findByRole("link", { name: /^People/ });
  await waitFor(() => expect(learningLinks(second)).toEqual([]));
  // Each organization was asked in its own name.
  expect(requested.some((url) => url.includes("/organizations/with/"))).toBe(
    true,
  );
  expect(requested.some((url) => url.includes("/organizations/without/"))).toBe(
    true,
  );
});

const skill = (slug: string, title: string, ownerUserId: string | null) =>
  ({
    id: slug,
    slug,
    ownerUserId,
    title,
    summary: `${title}, step by step.`,
    instructions: "Do it.",
    grantedTo: [],
    tools: [],
    usableOnYourBots: ownerUserId !== null,
  }) as Skill;

/**
 * The Skills page, with a skill the person wrote, an admin's, a learned one and a browser to teach in, opened
 * the way the app opens it: its route's loader warms what its first screen reads first.
 */
async function skillsPage() {
  queryClient.setQueryData(skillKeys.list(), [
    skill("weekly-report", "Weekly report", "me"),
    skill("onboarding", "Onboarding", null),
  ]);
  queryClient.setQueryData(learningKeys.personal, {
    mode: "closed",
    sharingAllowed: true,
    skills: [
      {
        name: "refund-order",
        description: "Refunds an order.",
        open: false,
        approvedBy: null,
        sharing: "none",
      },
    ],
  });
  queryClient.setQueryData(learningKeys.review, {
    canReview: true,
    autoApprove: null,
    approved: 0,
    spaces: [],
  });
  queryClient.setQueryData(browserKeys.state, { available: true });
  queryClient.setQueryData(agentListQueryOptions().queryKey, []);
  queryClient.setQueryData(agentListQueryOptions(true).queryKey, []);
  await (SkillsRoute.options.loader as (match: unknown) => Promise<void>)({
    context: { queryClient },
  });
  const root = createRootRoute();
  const routes = [
    createRoute({
      path: "/skills",
      getParentRoute: () => root,
      component: () => <SkillsSettingsPage creating={false} />,
    }),
    createRoute({
      path: "/skills/$slug",
      getParentRoute: () => root,
      component: () => null,
    }),
    createRoute({
      path: "/browser",
      getParentRoute: () => root,
      component: () => null,
    }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The links on the page to each skill's own screen, by their address. */
const skillLinks = (view: ReturnType<typeof render>) =>
  view
    .queryAllByRole("link")
    .map((link) => link.getAttribute("href"))
    .filter((href) => href?.startsWith("/skills/"));

test("Skills lists the skills the person wrote, and nothing of Learning, where the organization has none", async () => {
  serve({ acme: false });
  signedIn("acme");
  const view = await skillsPage();
  await view.findByRole("heading", { level: 1, name: "Plugins" });
  await waitFor(() =>
    expect(view.queryByRole("heading", { name: "Learning" })).toBeNull(),
  );
  // What the person wrote, and the organization's, still open their own screens.
  expect(skillLinks(view)).toEqual([
    "/skills/weekly-report",
    "/skills/onboarding",
  ]);
  expect(view.getByRole("heading", { name: "Your skills" })).toBeTruthy();
  // No learned skill to open, no recording to make, no sharing to choose.
  expect(view.queryByRole("button", { name: /Refund order/ })).toBeNull();
  expect(
    view
      .queryAllByRole("link")
      .filter((link) => link.getAttribute("href") === "/browser"),
  ).toEqual([]);
  expect(
    view
      .queryAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed")),
  ).toEqual([]);
  // And nothing of Learning's was asked of the server.
  expect(requested.filter((url) => url.includes("learning"))).toEqual([]);
});

test.each([
  ["says true", true],
  ["says nothing", undefined],
])("Skills is as it was where the server %s", async (_, learning) => {
  serve({ acme: learning });
  signedIn("acme");
  const view = await skillsPage();
  await view.findByRole("heading", { name: "Learning" });
  await settleReactWork();
  expect(view.getByRole("heading", { name: "Learning" })).toBeTruthy();
  expect(view.getByRole("button", { name: /Refund order/ })).toBeTruthy();
  expect(
    view
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href") === "/browser"),
  ).toHaveLength(1);
  expect(
    view
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed")),
  ).toHaveLength(3);
  expect(skillLinks(view)).toEqual([
    "/skills/weekly-report",
    "/skills/onboarding",
  ]);
});
