import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { queryClient } from "@/query-client";
import { type OnboardingServer, serveOnboarding } from "./onboarding-api";
import { type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Each setup walked from its first step to a first task handed to home, pressing what a person
 * would, and the steps it went through. OpenBot Cloud's terms page comes before onboarding and has
 * its own tests (service-terms.test.tsx).
 */

// The booking calendar's frame keeps its address but never fetches it.
beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost:3010",
    settings: { navigation: { disableChildFrameNavigation: true } },
  }),
);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const stepOf = (view: OnboardingView) =>
  (view.router.state.location.search as { step?: string }).step;
const press = async (view: OnboardingView, name: string) => {
  const button = (await view.findByRole(
    "button",
    { name },
    { timeout: 3_000 },
  )) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false), { timeout: 3_000 });
  fireEvent.click(button);
};

/** What each step was seen to say, by step. */
type Seen = { steps: string[]; said: Record<string, string> };

/** Walks from wherever onboarding opens to a first task handed to home. */
async function walk(
  view: OnboardingView,
  server: OnboardingServer,
): Promise<Seen> {
  const seen: Seen = { steps: [], said: {} };
  for (let turn = 0; turn < 10; turn += 1) {
    const step = await waitFor(
      () => {
        const at = stepOf(view);
        if (!at) throw new Error("no step yet");
        return at;
      },
      { timeout: 3_000 },
    );
    seen.steps.push(step);
    // Wait for the step itself, then read what it says.
    await waitFor(
      () =>
        expect(
          view.container.querySelector(`[data-onboarding-step="${step}"] h1`),
        ).not.toBeNull(),
      { timeout: 3_000 },
    );
    const body = view.container.querySelector(
      `[data-onboarding-step="${step}"]`,
    );
    switch (step) {
      case "welcome":
        await press(view, "Continue");
        seen.said.welcome = body?.textContent ?? "";
        break;
      case "about":
        seen.said.about = [...(body?.querySelectorAll("label") ?? [])]
          .map((label) => label.textContent)
          .join(", ");
        await press(view, "Continue");
        break;
      case "ai": {
        // On OpenBot Cloud the step waits for an AI: one is connected, as if in the chooser.
        const own = server.state.personalAi;
        if (own?.required) {
          server.state.personalAi = { ...own, uses: "personal" };
          await queryClient.invalidateQueries();
          await press(view, "Continue");
        } else await press(view, "Skip for now");
        break;
      }
      case "apps":
        await waitFor(
          () =>
            expect(view.container.querySelector("[data-apps]")).not.toBeNull(),
          { timeout: 3_000 },
        );
        seen.said.apps =
          view.container.querySelector("h1")?.getAttribute("aria-label") ?? "";
        await press(view, "Continue");
        break;
      case "preferences":
        await press(view, "Continue");
        break;
      case "business":
        await press(view, "Maybe later");
        break;
      case "task": {
        seen.said.task = body?.textContent ?? "";
        // The decision card's first row is picked; Continue sends it.
        const picked = await waitFor(
          () => {
            const found = view.container.querySelector<HTMLInputElement>(
              "[data-first-task] input[type=radio]:checked",
            );
            if (!found) throw new Error("no suggestions");
            return found;
          },
          { timeout: 3_000 },
        );
        const send = view.getByRole("button", { name: "Continue" });
        expect(send.closest("[data-first-task]")).not.toBeNull();
        fireEvent.click(send);
        await waitFor(
          () => expect(view.router.state.location.pathname).toBe("/"),
          { timeout: 3_000 },
        );
        expect(
          (view.router.state.location.state as { firstTask?: string })
            .firstTask,
        ).toBe(picked.getAttribute("aria-label") ?? "");
        expect(server.completions).toBe(1);
        return seen;
      }
      default:
        throw new Error(`a step the walk doesn't know: ${step}`);
    }
    await waitFor(
      () =>
        expect(
          view.router.state.location.pathname !== "/onboarding" ||
            stepOf(view) !== step,
        ).toBe(true),
      { timeout: 3_000 },
    );
  }
  throw new Error("the walk never reached a first task");
}

test("OpenBot Cloud, an owner: About you, Your AI for everyone, apps, preferences, OpenBot for Business, the task", async () => {
  const server = serveOnboarding("cloud-owner");
  const seen = await walk(openOnboarding("/onboarding"), server);
  expect(seen.steps).toEqual([
    "about",
    "ai",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
  expect(seen.said.about).toContain("Organization");
});

test("OpenBot Cloud, a member with the organization's AI: no Your AI, OpenBot for Business", async () => {
  const server = serveOnboarding("cloud-member");
  const seen = await walk(openOnboarding("/onboarding"), server);
  expect(seen.steps).toEqual([
    "about",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
  expect(seen.said.task).toContain("General Assistant");
});

test("a company's OpenBot, an admin with an AI from configuration: Welcome, no Your AI", async () => {
  const server = serveOnboarding("company-admin");
  const seen = await walk(openOnboarding("/onboarding"), server);
  expect(seen.steps).toEqual([
    "welcome",
    "about",
    "apps",
    "preferences",
    "task",
  ]);
  expect(seen.said.welcome).toContain("your company's servers");
});

test("a company's OpenBot, a member who can connect nothing: no Your AI", async () => {
  const server = serveOnboarding("company-member");
  const seen = await walk(openOnboarding("/onboarding"), server);
  expect(seen.steps).toEqual([
    "welcome",
    "about",
    "apps",
    "preferences",
    "task",
  ]);
});

test("OpenBot Desktop: this computer, the name only, Your AI, no learning, OpenBot for Business, Personal Assistant", async () => {
  const server = serveOnboarding("desktop");
  const seen = await walk(openOnboarding("/onboarding"), server);
  expect(seen.steps).toEqual([
    "welcome",
    "about",
    "ai",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
  expect(seen.said.welcome).toContain("this computer");
  expect(seen.said.about).not.toContain("Organization");
  expect(seen.said.apps).not.toContain("learn from past interactions");
  expect(seen.said.task).toContain("Personal Assistant");
});
