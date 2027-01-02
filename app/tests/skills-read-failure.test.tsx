import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { SkillPage } from "@/components/manage/skill-page";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { learningKeys } from "@/lib/learning/queries";
import { skillKeys } from "@/lib/skills/queries";
import { Route as AdminSkillsRoute } from "@/routes/_authed/admin/skills";
import { ME_PATH, meBody } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * The three places skills are listed or opened, when the skills list (`listSkills`) fails.
 *
 * Each read `data?.skills ?? []` once `isPending` was false, and `isPending` goes false on a failed
 * fetch exactly as it does on a successful one: a request that never came back was drawn as "You
 * don't have any skills yet.", "No skills yet." and "That skill no longer exists", to people who
 * may have written a dozen. `agent-roster-error.test.tsx` is the same mistake on the agent screens.
 *
 * Only the skills read fails here; who is signed in and the roster answer.
 *
 * THE HARNESS IS THIS REPOSITORY'S, as in `agent-roster-error.test.tsx` and
 * `boundaries-read-failure.test.tsx`: `GlobalRegistrator` in `beforeAll`/`afterAll`, `cleanup` in
 * `afterEach`, queries off `render()`'s own return, a `QueryClient` with `retry: false`, and the
 * page drawn under a root route for its links.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;

beforeEach(() => {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0];
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          headers: { "content-type": "application/json" },
        });
      if (path === ME_PATH) {
        return json(
          meBody({
            user: {
              id: "user-1",
              email: "person@example.com",
              role: "admin",
              onboarding: null,
            },
          }),
        );
      }
      const bots = answerBotsList(path, init, { visible: [] });
      if (bots) return bots;
      // The one read under test: a 500 with no body, the shape a broken server sends.
      return new Response(null, { status: 500 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

/** A client the failing query settles on in one attempt, so no test waits on a retry. */
function failingQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** A client already holding a skills list with nothing in it: the honest empty answer. */
function answeredEmpty() {
  const client = failingQueryClient();
  client.setQueryData(skillKeys.list(), []);
  // The organization has Learning: the server said so (`learning` on the deployment).
  client.setQueryData(learningKeys.offered, true);
  // Nothing learned either: the person has no skills at all. Held, so only the skills read fails.
  client.setQueryDefaults(learningKeys.personal, { staleTime: Infinity });
  client.setQueryData(learningKeys.personal, {
    mode: "closed",
    sharingAllowed: true,
    skills: [],
  });
  return client;
}

async function waitForFailedRead(client: QueryClient) {
  await waitFor(() => {
    expect(client.getQueryState(skillKeys.list())?.status).toBe("error");
  });
}

/** Settings -> Skills, the page a person's skills are listed on. */
function renderSkills(client: QueryClient) {
  return renderAlone(client, () => <SkillsSettingsPage creating={false} />);
}

/** A component that reads no route of its own, drawn under a root route for `Link`/`useNavigate`. */
function renderAlone(client: QueryClient, Component: ComponentType) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <Component /> }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a person's skills page says the skills failed to load, not that they have none", async () => {
  const client = failingQueryClient();
  const view = renderSkills(client);
  await waitForFailedRead(client);

  expect(
    await view.findByText(
      "Couldn't load the skills you wrote. Try again in a moment.",
    ),
  ).toBeTruthy();
  expect(
    view.queryByText(
      "No skills yet. Write one with New skill, or teach a Bot a task.",
    ),
  ).toBeNull();
});

test("a person with genuinely no skills is still told so", async () => {
  const client = answeredEmpty();
  const view = renderSkills(client);
  await waitForFailedRead(client);

  expect(
    await view.findByText(
      "No skills yet. Write one with New skill, or teach a Bot a task.",
    ),
  ).toBeTruthy();
  expect(
    view.queryByText(
      "Couldn't load the skills you wrote. Try again in a moment.",
    ),
  ).toBeNull();
});

/** Admin, Skills: the route's own page at its real address. */
function renderAdminSkills(client: QueryClient) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/admin/skills"] }),
    routeTree: routeTreeWith(createRootRoute(), [real(AdminSkillsRoute)]),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the admin skills page says the skills failed to load, not that there are none", async () => {
  const client = failingQueryClient();
  const view = renderAdminSkills(client);
  await waitForFailedRead(client);

  expect(
    await view.findByText("Couldn't load skills. Try again in a moment."),
  ).toBeTruthy();
  expect(view.queryByText("No skills yet")).toBeNull();
});

test("a deployment with genuinely no skills still says so on the admin page", async () => {
  const client = answeredEmpty();
  const view = renderAdminSkills(client);
  await waitForFailedRead(client);

  expect(await view.findByText("No skills yet")).toBeTruthy();
  expect(
    view.queryByText("Couldn't load skills. Try again in a moment."),
  ).toBeNull();
});

test("opening a skill to edit says it failed to load, not that it no longer exists", async () => {
  const client = failingQueryClient();
  const view = renderAlone(client, () => (
    <SkillPage editing place="you" slug="triage" />
  ));
  await waitForFailedRead(client);

  expect(
    await view.findByText("Couldn't load this skill. Try again in a moment."),
  ).toBeTruthy();
  expect(view.queryByText("Skill not found")).toBeNull();
});
