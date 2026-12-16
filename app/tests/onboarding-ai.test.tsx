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
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your AI: "Bring your own AI, we won't restrict your usage.", then the providers.
 * An owner or admin connects the organization's AI for everyone, or only their own; a member their
 * own; OpenBot Desktop for this computer. Only OpenBot Cloud holds someone here until an AI is
 * connected; anywhere else the button reads "Skip for now" until one is.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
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
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

const SENTENCE = "Bring your own AI, we won't restrict your usage.";

const chooser = (view: OnboardingView) =>
  waitFor(() => {
    const found = view.container.querySelector<HTMLElement>("[data-ai-scope]");
    if (!found) throw new Error("no chooser");
    return found;
  });
const button = (view: OnboardingView, name: string) =>
  view.findByRole("button", { name }) as Promise<HTMLButtonElement>;

test("the sentence comes in, then nothing for two seconds, then the providers", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai", { motion: true });
  await view.findByRole("heading", { level: 1, name: SENTENCE });
  // Nine words take two seconds, and the providers wait two more.
  await Bun.sleep(3_000);
  expect(view.container.querySelector("[data-ai-scope]")).toBeNull();
  await waitFor(
    () =>
      expect(view.container.querySelector("[data-ai-scope]")).not.toBeNull(),
    {
      timeout: 3_000,
    },
  );
}, 10_000);

test("with reduce motion the providers are there at once", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).textContent).toContain("OpenAI");
});

test("an owner connects for everyone, and Only for me switches to their own", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).getAttribute("data-ai-scope")).toBe(
    "organization",
  );
  fireEvent.click(await button(view, "Only for me"));
  await waitFor(async () =>
    expect((await chooser(view)).getAttribute("data-ai-scope")).toBe(
      "personal",
    ),
  );
  fireEvent.click(await button(view, "For everyone"));
  await waitFor(async () =>
    expect((await chooser(view)).getAttribute("data-ai-scope")).toBe(
      "organization",
    ),
  );
});

test("a member with no AI connects their own, with no choice for everyone", async () => {
  serveOnboarding("cloud-member", {
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: false, source: "none" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).getAttribute("data-ai-scope")).toBe("personal");
  expect(view.queryByRole("button", { name: "Only for me" })).toBeNull();
});

test("OpenBot Desktop connects for this computer, with no Only for me", async () => {
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 0,
  };
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).getAttribute("data-ai-scope")).toBe(
    "organization",
  );
  expect(view.queryByRole("button", { name: "Only for me" })).toBeNull();
});

test("on OpenBot Cloud, Continue waits for an AI", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByRole("button", { name: "Anthropic" });
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(view.queryByRole("button", { name: "Skip for now" })).toBeNull();
  fireEvent.click(await button(view, "Anthropic"));
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  fireEvent.click(await button(view, "Back"));
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  server.state.organizationAi = {
    ready: true,
    editable: true,
    source: "stored",
  };
  server.state.personalAi = {
    uses: "organization",
    required: true,
    available: true,
  };
  await queryClient.invalidateQueries();
  await waitFor(async () =>
    expect((await button(view, "Continue")).disabled).toBe(false),
  );
  fireEvent.click(await button(view, "Anthropic"));
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await button(view, "Continue"));
  await atStep(view, "apps");
});

test("elsewhere it can be skipped, and reads Continue once an AI is connected", async () => {
  const server = serveOnboarding("company-admin", {
    personalAi: { uses: "none", required: false, available: false },
    organizationAi: { ready: false, editable: true, source: "none" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  await chooser(view);
  expect((await button(view, "Skip for now")).disabled).toBe(false);
  server.state.organizationAi = {
    ready: true,
    editable: true,
    source: "stored",
  };
  server.state.personalAi = {
    uses: "organization",
    required: false,
    available: false,
  };
  await queryClient.invalidateQueries();
  await button(view, "Continue");
  expect(view.queryByRole("button", { name: "Skip for now" })).toBeNull();
});

test("the step has no Signed in as, and no Sign out of its own: the page's is the one", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  await chooser(view);
  const signOuts = await view.findAllByRole("button", { name: "Sign out" });
  expect(signOuts).toHaveLength(1);
  expect(signOuts[0].closest("[data-onboarding-step]")).toBeNull();
  expect(view.queryByText(/^Signed in as/)).toBeNull();
});

test("providers appear in one flat scrolling list without descriptions", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  const scope = await chooser(view);
  const openAi = await view.findByRole("button", { name: "OpenAI" });
  expect(view.queryByRole("button", { name: /^Show (more|less)$/ })).toBeNull();
  // The rows Show more used to hide are in the list, which scrolls inside the card.
  const list = scope.querySelector<HTMLElement>("[data-ai-providers-scroll]");
  expect(list).not.toBeNull();
  expect(list?.querySelector("button")).not.toBeNull();
  expect(openAi.getAttribute("data-variant")).toBe("default");
  expect(
    openAi
      .querySelector("[data-slot=item-media]")
      ?.getAttribute("data-variant"),
  ).toBe("default");
  expect(list?.querySelector("[data-slot=separator]")).not.toBeNull();
  expect(list?.querySelector("[data-slot=item-description]")).toBeNull();
  expect(
    (list?.querySelectorAll("[data-slot=item]") ?? []).length,
  ).toBeGreaterThan(6);
});

/*
 * The "Connect your AI" funnel's first two steps, as the page reports them to the server
 * (recordOnboardingEvent): the providers shown, once a visit, and each provider chosen, with its way
 * in once one is chosen. The last step, connected, is the server's alone and never sent from here.
 */
const reports = (server: ReturnType<typeof serveOnboarding>) =>
  server.onboardingEvents.map((event) => event.body);

test("the funnel: the providers shown is reported once, and each provider chosen with whose AI it connects", async () => {
  const server = serveOnboarding("cloud-member", {
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: false, source: "none" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  await chooser(view);
  await waitFor(() =>
    expect(reports(server)).toEqual([
      { step: "ai", action: "viewed", connects: "personal" },
    ]),
  );
  fireEvent.click(await view.findByRole("button", { name: /^Anthropic/ }));
  await view.findByRole("heading", { level: 2, name: "Anthropic" });
  await waitFor(() => expect(reports(server)).toHaveLength(2));
  expect(reports(server)[1]).toMatchObject({
    step: "ai",
    action: "provider_clicked",
    connects: "personal",
    provider: "anthropic",
  });
  // Back to the list and a second provider: a second report, and still one viewed.
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await view.findByRole("button", { name: /^OpenAI/ }));
  await waitFor(() => expect(reports(server)).toHaveLength(3));
  expect(reports(server)[2]).toMatchObject({
    action: "provider_clicked",
    provider: "openai",
  });
  expect(
    reports(server).filter((report) => report.action === "viewed"),
  ).toHaveLength(1);
  // Each report is its own, under a key of its own, so a retry of one is never another.
  const keys = server.onboardingEvents.map((event) => event.key);
  expect(keys.every(Boolean)).toBe(true);
  expect(new Set(keys).size).toBe(keys.length);
  // Nothing the page sends says it connected: that is the server's to count.
  expect(
    server.requests.filter((request) => request.includes("onboarding-events")),
  ).toHaveLength(3);
});

test("an owner's choice is reported for the organization's AI, and for their own after Only for me", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await view.findByRole("button", { name: /^Anthropic/ }));
  await waitFor(() => expect(reports(server)).toHaveLength(2));
  expect(reports(server)).toMatchObject([
    { action: "viewed", connects: "organization" },
    {
      action: "provider_clicked",
      connects: "organization",
      provider: "anthropic",
    },
  ]);
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await button(view, "Only for me"));
  fireEvent.click(await view.findByRole("button", { name: /^OpenAI/ }));
  await waitFor(() => expect(reports(server)).toHaveLength(3));
  expect(reports(server)[2]).toMatchObject({
    action: "provider_clicked",
    connects: "personal",
    provider: "openai",
  });
});

test("inside OpenBot Desktop nothing is reported unless Share usage data is on", async () => {
  const usage = { shared: false };
  (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke: async (command: string) =>
      command.endsWith("usage_data") ? usage : null,
    transformCallback: () => 0,
  };
  const off = serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await view.findByRole("button", { name: /^Anthropic/ }));
  await view.findByRole("heading", { level: 2, name: "Anthropic" });
  await settleReactWork();
  expect(off.onboardingEvents).toEqual([]);
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();

  usage.shared = true;
  const on = serveOnboarding("desktop");
  const again = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await again.findByRole("button", { name: /^Anthropic/ }));
  await waitFor(() => expect(reports(on)).toHaveLength(2));
  expect(reports(on)).toMatchObject([
    { action: "viewed", connects: "desktop" },
    { action: "provider_clicked", connects: "desktop", provider: "anthropic" },
  ]);
});

test("a chosen provider is a heading and Back returns to the list", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await view.findByRole("button", { name: /^Anthropic/ }));
  await view.findByRole("heading", { level: 2, name: "Anthropic" });
  expect(view.queryByRole("button", { name: /^Anthropic/ })).toBeNull();
  fireEvent.click(await button(view, "Back"));
  await view.findByRole("button", { name: /^OpenAI/ });
  expect(view.queryByRole("button", { name: "Back" })).toBeNull();
});
