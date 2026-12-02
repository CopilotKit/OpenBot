import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { RESEARCH_ROLES } from "@openbot/shared/research";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { authKeys } from "@/lib/auth/queries";
import { browserKeys } from "@/lib/browser/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { learningKeys } from "@/lib/learning/queries";
import { type Skill, skillKeys } from "@/lib/skills/queries";
import { Route as CapabilitiesRoute } from "@/routes/_authed/_app/capabilities.index";
import { Route as CapabilitiesMemoryRoute } from "@/routes/_authed/_app/capabilities.memory";
import { Route as CapabilitiesSkillsRoute } from "@/routes/_authed/_app/capabilities.skills";
import { Route as LearningRoute } from "@/routes/_authed/settings/learning";
import { settleReactWork } from "./settle-react-work";

/**
 * Skills: the one page for "what does it know how to do?". The skills you wrote and the
 * ones your Bots learned are one list, each marked with how it was made.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const skill = (
  slug: string,
  title: string,
  ownerUserId: string | null,
): Skill => ({
  id: slug,
  slug,
  ownerUserId,
  title,
  summary: `${title}, step by step.`,
  instructions: "Do it.",
  grantedTo: [],
  tools: [],
  usableOnYourBots: ownerUserId !== null,
});

const refundOrder = {
  name: "refund-order",
  description: "Refunds an order.",
  open: false,
  approvedBy: null,
  sharing: "none",
};

function draw(
  edition: "team" | "personal",
  {
    browser = false,
    learning = true,
    written = true,
    learned = [refundOrder] as unknown[],
    viewing = undefined as string | undefined,
    skills = undefined as Skill[] | undefined,
  } = {},
) {
  global.fetch = (async () =>
    Response.json({}, { status: 404 })) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "user",
  });
  if (written) {
    client.setQueryData(
      skillKeys.list(),
      skills ?? [
        skill("weekly-report", "Weekly report", "me"),
        skill("onboarding", "Onboarding", null),
      ],
    );
  }
  if (learning) {
    client.setQueryData(learningKeys.personal, {
      mode: "closed",
      sharingAllowed: true,
      skills: learned,
    });
  }
  client.setQueryData(learningKeys.review, {
    canReview: true,
    autoApprove: null,
    approved: 0,
    spaces: [],
  });
  client.setQueryData(browserKeys.state, { available: browser });
  const root = createRootRoute();
  const page = createRoute({
    path: "/skills",
    getParentRoute: () => root,
    component: () => <SkillsSettingsPage creating={false} viewing={viewing} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The card of rows under a section heading. */
function section(view: ReturnType<typeof draw>, heading: string) {
  const title = view.getByRole("heading", { name: heading });
  return title.closest("section") as HTMLElement;
}

test("your written and learned skills are one list, each marked with how it was made", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Skills" });
  const yours = section(view, "Your skills");
  const written = within(yours).getByText("Weekly report");
  expect(written.textContent).toContain("Written");
  const learned = within(yours).getByText("Refund order");
  expect(learned.textContent).toContain("Learned");
  // The admin's skill is not yours: it is under Workspace skills, unmarked and read-only.
  expect(within(yours).queryByText("Onboarding")).toBeNull();
  const workspace = section(view, "Workspace skills");
  expect(within(workspace).getByText("Onboarding")).toBeTruthy();
});

test("in the personal edition, the skills written for every Bot are yours too, and open their own page", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Skills" });
  const yours = section(view, "Your skills");
  const everyBot = within(yours).getByText("Onboarding");
  expect(everyBot.textContent).toContain("Written");
  expect(everyBot.closest("a")?.getAttribute("href")).toBe(
    "/skills/onboarding",
  );
  expect(view.queryByRole("heading", { name: "Workspace skills" })).toBeNull();
});

test("New skill opens the side panel, and Teach a Bot is a row where a browser can run", async () => {
  const view = draw("team", { browser: true });
  await view.findByRole("heading", { name: "Skills" });
  expect(view.getByText("New skill").closest("a")?.getAttribute("href")).toBe(
    "/skills?new=true",
  );
  const teach = section(view, "Teach a Bot");
  expect(
    within(teach).getByText("Record a task").closest("a")?.getAttribute("href"),
  ).toBe("/browser");
});

test("in the personal edition, New skill opens the form whose skill has a switch per Bot", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Skills" });
  expect(view.getByText("New skill").closest("a")?.getAttribute("href")).toBe(
    "/skills/new",
  );
});

test("no Teach a Bot row where OpenBot can't run a browser for you", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Skills" });
  expect(view.queryByRole("heading", { name: "Teach a Bot" })).toBeNull();
});

test("the skills you wrote and New skill stay when Learning can't be read", async () => {
  const view = draw("team", { learning: false });
  await view.findByRole("heading", { name: "Skills" });
  await view.findByText(
    "Couldn't load your Learning settings. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Weekly report")).toBeTruthy();
  expect(view.getByText("New skill")).toBeTruthy();
  expect(view.queryByText(/No skills yet/)).toBeNull();
});

test("in the personal edition too, the skills you wrote and New skill stay when Learning can't be read", async () => {
  const view = draw("personal", { learning: false });
  await view.findByRole("heading", { name: "Skills" });
  await view.findByText(
    "Couldn't load your Learning settings. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Weekly report")).toBeTruthy();
  expect(within(yours).getByText("Onboarding")).toBeTruthy();
  expect(view.getByText("New skill")).toBeTruthy();
  expect(view.queryByText(/No skills yet/)).toBeNull();
});

test("no empty state when the skills you wrote couldn't be read", async () => {
  const view = draw("team", { written: false });
  await view.findByText(
    "Couldn't load the skills you wrote. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Refund order")).toBeTruthy();
  cleanup();

  const empty = draw("team", { written: false, learned: [] });
  await empty.findByText(
    "Couldn't load the skills you wrote. Try again in a moment.",
  );
  expect(empty.queryByText(/No skills yet/)).toBeNull();
});

function redirectOf(
  route: { options: { beforeLoad?: unknown } },
  input: unknown = {},
) {
  try {
    (route.options.beforeLoad as (input: unknown) => void)(input);
  } catch (thrown) {
    return (thrown as { options?: { to?: string; search?: unknown } }).options;
  }
  return undefined;
}

test("Capabilities and Learning open Skills and Memory", () => {
  expect(redirectOf(CapabilitiesRoute as never)?.to).toBe("/skills");
  expect(redirectOf(LearningRoute as never)?.to).toBe("/skills");
  expect(redirectOf(CapabilitiesMemoryRoute as never)?.to).toBe("/memory");
  // The side panel's state travels with the old address.
  expect(
    redirectOf(CapabilitiesSkillsRoute as never, {
      search: { edit: "weekly-report" },
    }),
  ).toMatchObject({
    to: "/skills",
    search: { edit: "weekly-report" },
  });
});

test("both lists come before the setting about who else's Bots use them", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Workspace skills" });
  const headings = view
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
  expect(headings.indexOf("Your skills")).toBeLessThan(
    headings.indexOf("Workspace skills"),
  );
  expect(headings.indexOf("Workspace skills")).toBeLessThan(
    headings.indexOf("Who else's Bots use your skills"),
  );
});

test("a skill you wrote opens to be read, and a workspace skill too", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Workspace skills" });
  const yours = section(view, "Your skills");
  expect(
    within(yours).getByText("Weekly report").closest("a")?.getAttribute("href"),
  ).toBe("/skills?skill=weekly-report");
  const workspace = section(view, "Workspace skills");
  expect(
    within(workspace)
      .getByText("Onboarding")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/skills?skill=onboarding");
});

test("a skill opens read first: its name, who wrote it, its one-liner, tools and instructions, with Edit", async () => {
  const view = draw("team", {
    viewing: "weekly-report",
    skills: [
      {
        ...skill("weekly-report", "Weekly report", "me"),
        instructions: "Read the closed issues.\n\nWrite a short report.",
      },
    ],
  });
  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Weekly report",
  });
  const panel = heading.closest("header")?.parentElement as HTMLElement;
  expect(
    within(panel).getByText("Written by you · /weekly-report"),
  ).toBeTruthy();
  expect(within(panel).getByText("Weekly report, step by step.")).toBeTruthy();
  expect(
    within(panel).getByRole("heading", { name: "Tools it needs" }),
  ).toBeTruthy();
  expect(within(panel).getByText("None")).toBeTruthy();
  // The instructions as text, not in a field.
  expect(within(panel).queryByRole("textbox")).toBeNull();
  expect(within(panel).getByText(/Read the closed issues\./).textContent).toBe(
    "Read the closed issues.\n\nWrite a short report.",
  );
  expect(
    within(panel).getByText("Edit").closest("a")?.getAttribute("href"),
  ).toBe("/skills?edit=weekly-report");
  expect(within(panel).queryByText("Edit skill")).toBeNull();
});

test("a workspace skill opens read-only: an admin wrote it, so there is no Edit", async () => {
  const view = draw("team", { viewing: "onboarding" });
  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Onboarding",
  });
  const panel = heading.closest("header")?.parentElement as HTMLElement;
  expect(
    within(panel).getByText("Written by an admin for everyone · /onboarding"),
  ).toBeTruthy();
  expect(within(panel).queryByText("Edit")).toBeNull();
});

test("the tools a skill needs are named by app, and one no app offers keeps its own name", async () => {
  const view = draw("team", {
    viewing: "weekly-report",
    skills: [
      {
        ...skill("weekly-report", "Weekly report", "me"),
        tools: [RESEARCH_ROLES[0]?.ref ?? "", "acme-crm/find_contact"],
      },
    ],
  });
  await view.findByRole("heading", { level: 1, name: "Weekly report" });
  expect(await view.findByText("Web research")).toBeTruthy();
  expect(view.getByText(RESEARCH_ROLES[0]?.label ?? "")).toBeTruthy();
  expect(view.getByText("Not available here")).toBeTruthy();
  expect(view.getByText("acme-crm/find_contact")).toBeTruthy();
});
