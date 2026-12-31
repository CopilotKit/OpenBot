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
  ASK_EVERY_CHANGE_TITLE,
} from "@/components/approvals/ask-first-copy";
import { notifyPromptAnswered } from "@/components/notifications/notify-prompt";
import { refreshNotificationPermission } from "@/lib/notifications/permission";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your preferences: "What about your preferences?", then Ask before (where the person may set
 * their own rules) and notifications (where this browser can show them), each off at first, then
 * Continue. Notifications make the same offer the conversation's prompt makes, so that prompt
 * doesn't ask again.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

let permission: NotificationPermission;
let prompted: NotificationPermission;
let asked: number;
const originalNotification = (globalThis as { Notification?: unknown })
  .Notification;
const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();

beforeEach(() => {
  window.localStorage.clear();
  permission = "default";
  prompted = "granted";
  asked = 0;
  (globalThis as { Notification?: unknown }).Notification = {
    get permission() {
      return permission;
    },
    requestPermission: async () => {
      asked += 1;
      permission = prompted;
      return prompted;
    },
  };
  refreshNotificationPermission();
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  (globalThis as { Notification?: unknown }).Notification =
    originalNotification;
  refreshNotificationPermission();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const NOTIFY = "Get notified when your Bot finishes or needs your approval.";

const toggle = (view: OnboardingView, name: string) =>
  view.findByRole("switch", { name }) as Promise<HTMLElement>;
const on = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true" ||
  element.hasAttribute("data-checked");
/** Ask before, offered as one switch under the setting's own name. */
const askBefore = (view: OnboardingView) =>
  toggle(view, ASK_EVERY_CHANGE_TITLE);

test("both rows are there, both off at first (Risky changes), under the question", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=preferences");
  await view.findByRole("heading", {
    level: 1,
    name: "When should I ask?",
  });
  // Off is Risky changes.
  expect(on(await askBefore(view))).toBe(false);
  expect(on(await toggle(view, NOTIFY))).toBe(false);
  expect(
    (
      (await view.findByRole("button", {
        name: "Continue",
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

/*
 * FOUND ON STAGING (16 Dec 2026): onboarding offered this setting as an "Extra vigilant" switch while
 * Settings → Approvals and the card a Bot draws said "Ask before: Every change / Risky changes". It is
 * a switch again (22 Dec 2026: the screen's whole row was a wall of text in a setup step), under the
 * setting's own name, so the old name stays gone and the preview says it as the card does.
 */
test("Ask before every change, switched on, asks first from now on, by the name the screen and the card give it", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=preferences");
  const user = userEvent.setup({ document });
  const enabled = async () => {
    const control = await askBefore(view);
    await waitFor(() =>
      expect(
        control.hasAttribute("data-disabled") ||
          control.hasAttribute("disabled"),
      ).toBe(false),
    );
    return control;
  };
  await user.click(await enabled());
  await waitFor(() =>
    expect(server.askFirstChanges).toEqual([{ enabled: true }]),
  );
  await waitFor(async () => expect(on(await askBefore(view))).toBe(true));
  // The workspace preview beside the step says it, in the same words, and stops once it's back.
  const preview = view.container.querySelector("[data-workspace-preview]");
  const said = `${ASK_BEFORE_TITLE}: ${ASK_BEFORE_LABELS.every}`;
  await waitFor(() => expect(preview?.textContent).toContain(said));
  expect(view.container.textContent).not.toMatch(/vigilant/i);
  await user.click(await enabled());
  await waitFor(() =>
    expect(server.askFirstChanges).toEqual([
      { enabled: true },
      { enabled: false },
    ]),
  );
  await waitFor(() => expect(preview?.textContent).not.toContain(said));
});

test("without their own rules there is no Ask before", async () => {
  serveOnboarding("cloud-member", {
    capabilities: { customRules: false, proactive: true },
  });
  const view = openOnboarding("/onboarding?step=preferences");
  await toggle(view, NOTIFY);
  expect(
    view.queryByRole("switch", { name: ASK_EVERY_CHANGE_TITLE }),
  ).toBeNull();
});

test("turning notifications on asks the browser, and the prompt in a conversation won't ask again", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=preferences");
  fireEvent.click(await toggle(view, NOTIFY));
  await waitFor(() => expect(asked).toBe(1));
  await waitFor(async () => expect(on(await toggle(view, NOTIFY))).toBe(true));
  expect(notifyPromptAnswered()).toBe(true);
});

test("a browser that says no turns the switch back off, and says how to allow it later", async () => {
  serveOnboarding("cloud-member");
  prompted = "denied";
  const view = openOnboarding("/onboarding?step=preferences");
  fireEvent.click(await toggle(view, NOTIFY));
  await view.findByText(
    "This browser blocked notifications. Allow them in its site settings, then turn them on in Settings.",
  );
  expect(on(await toggle(view, NOTIFY))).toBe(false);
  expect(notifyPromptAnswered()).toBe(true);
});

test("back on the step after turning notifications on, the switch still says on", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=preferences");
  fireEvent.click(await toggle(view, NOTIFY));
  await waitFor(async () => expect(on(await toggle(view, NOTIFY))).toBe(true));
  const preview = view.container.querySelector("[data-workspace-preview]");
  await waitFor(() =>
    expect(preview?.textContent).toContain("Notifications are on"),
  );
  fireEvent.click(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(
      (view.router.state.location.search as { step?: string }).step,
    ).not.toBe("preferences"),
  );
  fireEvent.click(await view.findByRole("button", { name: "Back" }));
  await view.findByRole("heading", { level: 1, name: "When should I ask?" });
  expect(on(await toggle(view, NOTIFY))).toBe(true);
});
