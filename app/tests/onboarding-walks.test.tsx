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
import userEvent from "@testing-library/user-event";
import {
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
} from "@/components/approvals/ask-first-copy";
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
        await press(view, "Get started");
        seen.said.welcome = body?.textContent ?? "";
        break;
      case "about":
        seen.said.about = [...(body?.querySelectorAll("label") ?? [])]
          .map((label) => label.textContent)
          .join(", ");
        await press(view, "Continue");
        break;
      case "ai": {
        // The Cloud owner adds two verified providers through the real chooser.
        if (server.state.personalConnections) {
          const connect = async (provider: string, keyLabel: string) => {
            await press(view, provider);
            const field = await view.findByLabelText(keyLabel);
            await userEvent
              .setup({ document: field.ownerDocument })
              .type(field, "test-key");
            await press(view, "Connect");
          };
          await connect("ChatGPT", "OpenAI API key");
          await press(view, "Add more");
          await connect("Claude", "Anthropic API key");
          await view.findByText(/Uses your Anthropic API key/);
          await press(view, "Continue");
        } else await press(view, "Skip for now");
        break;
      }
      case "apps":
        if (server.state.personalConnections) {
          // The authorization return is covered separately. Supply its server confirmation here.
          server.state.connected.push("composio-gmail");
          await queryClient.invalidateQueries();
        }
        await waitFor(
          () =>
            expect(view.container.querySelector("[data-apps]")).not.toBeNull(),
          { timeout: 3_000 },
        );
        seen.said.apps =
          body?.querySelector("[data-apps-description]")?.textContent ?? "";
        await press(view, "Continue");
        break;
      case "preferences":
        if (server.state.personalConnections) {
          const user = userEvent.setup({ document });
          const select = (await view.findByRole("combobox", {
            name: ASK_BEFORE_TITLE,
          })) as HTMLElement;
          await waitFor(() =>
            expect(
              select.hasAttribute("data-disabled") ||
                select.hasAttribute("disabled"),
            ).toBe(false),
          );
          await user.click(select);
          await user.click(
            await view.findByRole("option", { name: ASK_BEFORE_LABELS.every }),
          );
          await waitFor(() => expect(server.state.askFirst).toBe(true));
        }
        await press(view, "Continue");
        break;
      case "business":
        await press(view, "Not now");
        break;
      case "task": {
        if (server.state.personalConnections) {
          const recap = await waitFor(() => {
            const text =
              view.container.querySelector("[data-setup-recap]")?.textContent;
            if (!text?.includes("Gmail connected"))
              throw new Error("Gmail missing from recap");
            return text;
          });
          expect(recap).toContain("OpenAI API key");
          expect(recap).toContain("Anthropic API key");
          expect(recap).toContain(
            `${ASK_BEFORE_TITLE}: ${ASK_BEFORE_LABELS.every}`,
          );
        }
        seen.said.task = body?.textContent ?? "";
        // Start task sends the decision card's selected suggestion.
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
        const send = view.getByRole("button", { name: "Start task" });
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

test("OpenBot Cloud, an owner: About you, Your AI, apps, preferences, OpenBot for Business, the task", async () => {
  const server = serveOnboarding("cloud-owner", { personalConnections: [] });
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
  expect(seen.said.apps).not.toContain("learn from past work");
  expect(seen.said.task).toContain("Personal Assistant");
});
