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
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your AI: "Choose your AI", then the providers.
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

const SENTENCE = "Choose your AI";

const chooser = (view: OnboardingView) =>
  waitFor(() => {
    const found = view.container.querySelector<HTMLElement>("[data-ai-scope]");
    if (!found) throw new Error("no chooser");
    return found;
  });
const button = (view: OnboardingView, name: string) =>
  view.findByRole("button", { name }) as Promise<HTMLButtonElement>;

test("the chooser and required Continue control are present without a delay", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai", { motion: true });
  await view.findByRole("heading", { level: 1, name: SENTENCE });
  expect((await chooser(view)).textContent).toContain("ChatGPT");
  expect((await button(view, "Continue")).disabled).toBe(true);
});

test("an owner chooses access after picking the provider", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).dataset.aiScope).toBe("personal");
  expect(view.queryByText("Who can use this connection?")).toBeNull();
  fireEvent.click(await button(view, "Claude"));
  await view.findByRole("heading", { level: 2, name: "Claude" });
  fireEvent.click(await button(view, "Everyone at Acme"));
  expect((await chooser(view)).dataset.aiScope).toBe("organization");
  await view.findByRole("heading", { level: 2, name: "Claude" });
  expect(document.activeElement).toBe(await button(view, "Everyone at Acme"));
  fireEvent.click(await button(view, "Back"));
  await button(view, "Claude");
  expect(view.queryByText("Who can use this connection?")).toBeNull();
  expect((await chooser(view)).dataset.aiScope).toBe("personal");
});

test("a member with no AI connects their own, with no choice for everyone", async () => {
  serveOnboarding("cloud-member", {
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: false, source: "none" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  expect((await chooser(view)).getAttribute("data-ai-scope")).toBe("personal");
  expect(view.queryByRole("button", { name: "Just me" })).toBeNull();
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
  expect(view.queryByRole("button", { name: "Just me" })).toBeNull();
});

test("on OpenBot Cloud, Continue waits for an AI", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByRole("button", { name: "Claude" });
  expect((await button(view, "Continue")).disabled).toBe(true);
  expect(view.queryByRole("button", { name: "Skip for now" })).toBeNull();
  fireEvent.click(await button(view, "Claude"));
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  fireEvent.click(await button(view, "Back"));
  expect((await button(view, "Continue")).disabled).toBe(true);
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
  await view.findByRole("heading", { name: "Your AI is connected" });
  // The server lists the organization's connections (several per organization): Add more is offered.
  await view.findByRole("button", { name: "Add more" });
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

test("the compact provider list keeps less common options behind a disclosure", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  const scope = await chooser(view);
  const openAi = await button(view, "ChatGPT");
  const list = scope.querySelector<HTMLElement>("[data-ai-provider-list]");
  expect(list).not.toBeNull();
  expect(list?.querySelectorAll("[data-slot=item]")).toHaveLength(4);
  expect(openAi.getAttribute("data-size")).toBe("xs");
  /*
   * Gemini and Grok publish no mark we may show (shared/marks/README.md): OpenBot's neutral icon,
   * never their letter, which reads as a logo we drew (OB-DESIGN-11).
   */
  for (const name of ["Gemini", "Grok"]) {
    const tile = (await button(view, name)).querySelector(
      "[data-provider-no-mark]",
    );
    expect(tile?.querySelector("svg")).not.toBeNull();
    expect(tile?.textContent).toBe("");
  }
  expect(view.queryByRole("button", { name: "OpenRouter" })).toBeNull();

  const more = await button(view, "More providers");
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  await button(view, "OpenRouter");
  expect(
    (await button(view, "Any OpenAI-compatible endpoint")).querySelector(
      ".icon-cloud",
    ),
  ).not.toBeNull();
  await button(view, "Amazon Bedrock");
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("false");
});

/*
 * The "Connect your AI" funnel's first two steps, as the page reports them to the server
 * (recordOnboardingEvent): the providers shown, once a visit, and each provider chosen, with its way
 * in once one is chosen. The last step, connected, is the server's alone and never sent from here.
 */
const reports = (server: ReturnType<typeof serveOnboarding>) =>
  server.onboardingEvents
    .map((event) => event.body)
    .filter(
      (body) =>
        body.step === "ai" &&
        (body.action === "viewed" || body.action === "provider_clicked"),
    );
/** Every report the page sent, the steps' shown and left included. */
const everyReport = (server: ReturnType<typeof serveOnboarding>) =>
  server.onboardingEvents.map((event) => event.body);

test("the funnel: the providers shown is reported once, and each provider chosen with whose AI it connects", async () => {
  const server = serveOnboarding("cloud-member", {
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: false, source: "none" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  await chooser(view);
  await waitFor(() =>
    expect(reports(server)).toMatchObject([
      { step: "ai", action: "viewed", connects: "personal" },
    ]),
  );
  fireEvent.click(await view.findByRole("button", { name: /^Claude/ }));
  await view.findByRole("heading", { level: 2, name: "Claude" });
  await waitFor(() => expect(reports(server)).toHaveLength(2));
  expect(reports(server)[1]).toMatchObject({
    step: "ai",
    action: "provider_clicked",
    connects: "personal",
    provider: "anthropic",
  });
  // Back to the list and a second provider: a second report, and still one viewed.
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await view.findByRole("button", { name: /^ChatGPT/ }));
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
    everyReport(server).filter((report) =>
      String(report.action).includes("connected"),
    ),
  ).toEqual([]);
});

test("changing access keeps the selected provider without reporting another pick", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await button(view, "Claude"));
  fireEvent.click(await button(view, "Everyone at Acme"));
  await view.findByRole("heading", { level: 2, name: "Claude" });
  await waitFor(() => expect(reports(server)).toHaveLength(2));
  expect(reports(server)).toMatchObject([
    { action: "viewed", connects: "personal" },
    {
      action: "provider_clicked",
      connects: "personal",
      provider: "anthropic",
    },
  ]);
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await button(view, "ChatGPT"));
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
  fireEvent.click(await view.findByRole("button", { name: /^Claude/ }));
  await view.findByRole("heading", { level: 2, name: "Claude" });
  await settleReactWork();
  expect(off.onboardingEvents).toEqual([]);
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();

  usage.shared = true;
  const on = serveOnboarding("desktop");
  const again = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await again.findByRole("button", { name: /^Claude/ }));
  await waitFor(() => expect(reports(on)).toHaveLength(2));
  expect(reports(on)).toMatchObject([
    { action: "viewed", connects: "desktop" },
    { action: "provider_clicked", connects: "desktop", provider: "anthropic" },
  ]);
});

test("a chosen provider is a heading and Back returns to the list", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await view.findByRole("button", { name: /^Claude/ }));
  await view.findByRole("heading", { level: 2, name: "Claude" });
  expect(view.queryByRole("button", { name: /^Claude/ })).toBeNull();
  fireEvent.click(await button(view, "Back"));
  await view.findByRole("button", { name: /^ChatGPT/ });
  expect(await button(view, "Back")).toBeTruthy();
});

test("adding a second provider preserves the first and its default across reload", async () => {
  const server = serveOnboarding("cloud-owner", { personalConnections: [] });
  const view = openOnboarding("/onboarding?step=ai");
  const connectKey = async (product: string, label: string) => {
    fireEvent.click(await button(view, product));
    const field = await view.findByLabelText(label);
    await userEvent
      .setup({ document: field.ownerDocument })
      .type(field, "test-key");
    const connect = await button(view, "Connect");
    expect(connect.disabled).toBe(false);
    fireEvent.click(connect);
  };
  await connectKey("ChatGPT", "OpenAI API key");
  await button(view, "Continue");
  fireEvent.click(await button(view, "Add more"));
  expect((await button(view, "Continue")).disabled).toBe(false);

  const writes = () =>
    server.requests.filter((r) => /^(POST|PUT) .+\/ai-connections?$/.test(r));
  fireEvent.click(
    await view.findByRole("button", { name: /^ChatGPT.*Connected/ }),
  );
  await button(view, "Add more");
  expect(writes()).toHaveLength(1);
  fireEvent.click(await button(view, "Add more"));
  fireEvent.click(await button(view, "Back"));
  fireEvent.click(await button(view, "Add more"));
  server.failing.add("personal-ai-write");
  await connectKey("Claude", "Anthropic API key");
  await view.findByRole("alert");
  expect(server.state.personalConnections).toHaveLength(1);
  server.failing.delete("personal-ai-write");
  fireEvent.click(await button(view, "Connect"));
  await view.findByText(/Uses your Anthropic API key/);
  expect(
    server.state.personalConnections?.map(({ provider, isDefault }) => [
      provider,
      isDefault,
    ]),
  ).toEqual([
    ["openai", true],
    ["anthropic", false],
  ]);
  expect(writes()).toHaveLength(3);
  cleanup();
  queryClient.clear();
  const again = openOnboarding("/onboarding?step=ai");
  await again.findByText(/Uses your Anthropic API key/);
  await button(again, "Add more");
  fireEvent.click(await button(again, "Continue"));
  await atStep(again, "apps");
});

test("where the server keeps one connection, the summary offers Change and Back", async () => {
  // No connection list (an older or single-connection server), so no Add more.
  serveOnboarding("cloud-member", {
    personalAi: { uses: "personal", required: true, available: true },
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByRole("heading", { name: "Your AI is connected" });
  expect(view.queryByRole("button", { name: "Add more" })).toBeNull();
  await button(view, "Back");
  fireEvent.click(await button(view, "Change"));
  await chooser(view);
  // Back from the chooser returns to the summary, not to the step before.
  fireEvent.click(await button(view, "Back"));
  await view.findByRole("heading", { name: "Your AI is connected" });
  await atStep(view, "ai");
});

test("the connected summary has Back to the step before", async () => {
  serveOnboarding("cloud-owner", {
    personalAi: { uses: "personal", required: true, available: true },
    personalConnections: [
      {
        id: "openai",
        provider: "openai",
        login: "api-key",
        ready: true,
        isDefault: true,
        problem: null,
        model: null,
        endpointHost: null,
        connectedAt: "2026-12-16T00:00:00Z",
      },
    ],
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByRole("heading", { name: "Your AI is connected" });
  await button(view, "Add more");
  fireEvent.click(await button(view, "Back"));
  await waitFor(() =>
    expect(
      (view.router.state.location.search as { step?: string }).step,
    ).not.toBe("ai"),
  );
});

/*
 * One connection, one name, on every screen that shows it: onboarding's AI step, its recap beside it,
 * Settings and Admin (which title a row with `connectionName`).
 * FOUND 2 JAN 2027: the step titled a connection by its provider ("Any OpenAI-compatible endpoint",
 * "Anthropic") and the recap dropped its host, while Settings and Admin said "Claude plan" and the host.
 */
test("a connection is titled the same on the AI step and its recap as in Settings", async () => {
  const connected = (
    provider: "anthropic" | "openai-compatible",
    login: "plan" | "endpoint",
    endpointHost: string | null,
    isDefault: boolean,
  ) => ({
    id: provider,
    provider,
    login,
    ready: true,
    isDefault,
    problem: null,
    model: null,
    endpointHost,
    connectedAt: "2026-12-16T00:00:00Z",
  });
  serveOnboarding("cloud-owner", {
    personalAi: { uses: "personal", required: true, available: true },
    personalConnections: [
      connected("anthropic", "plan", null, true),
      connected("openai-compatible", "endpoint", "llm.example.com", false),
    ],
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByRole("heading", { name: "Your AI is connected" });
  const stepTitles = () =>
    view
      .getAllByRole("status")
      .map((row) => row.querySelector("[data-slot=item-title]")?.textContent)
      .filter(Boolean);
  await waitFor(() =>
    expect(stepTitles()).toEqual(["Claude plan", "llm.example.com"]),
  );
  const recapLabels = () =>
    [
      ...view.container.querySelectorAll(
        "[data-workspace-preview] li span.font-medium",
      ),
    ].map((label) => label.textContent);
  await waitFor(() =>
    expect(recapLabels()).toEqual(
      expect.arrayContaining(["Claude plan", "llm.example.com"]),
    ),
  );
  expect(recapLabels()).not.toContain("Any OpenAI-compatible endpoint");
});

/*
 * A provider can take a key and still refuse to run anything: no credit, or its limit used up. The
 * step said "Your AI is connected", and the person found out from their first task.
 */
const detail =
  "OpenAI says this account is out of credit or over its spending limit. Add credit or raise the limit, then check again.";
const outOfCredit = () => ({
  id: "openai",
  provider: "openai" as const,
  login: "api-key" as const,
  ready: false,
  isDefault: true,
  problem: { code: "out-of-credit" as const, detail },
  model: null,
  endpointHost: null,
  connectedAt: "2026-12-16T00:00:00Z",
});

test("a person whose organization's AI runs their Bots is connected, and still told what is wrong with their own", async () => {
  serveOnboarding("cloud-owner", {
    personalAi: { uses: "organization", required: true, available: true },
    personalConnections: [outOfCredit()],
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByText(detail);
  await view.findByRole("heading", { name: "Your AI is connected" });
});

// The server never puts the organization's AI in place of a person's own, stopped or not.
test("a person's own AI that can't run needs attention, though the organization's works", async () => {
  serveOnboarding("cloud-owner", {
    personalAi: { uses: "personal", required: true, available: true },
    personalConnections: [outOfCredit()],
    organizationAi: { ready: true, editable: true, source: "stored" },
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByText(detail);
  await view.findByRole("heading", { name: "Your AI needs attention" });
});

test("a connection that can't run says why, and is connected once Check again finds it fixed", async () => {
  const server = serveOnboarding("cloud-owner", {
    personalAi: { uses: "personal", required: true, available: true },
    personalConnections: [outOfCredit()],
  });
  const view = openOnboarding("/onboarding?step=ai");
  await view.findByText(detail);
  expect(
    view.queryByRole("heading", { name: "Your AI is connected" }),
  ).toBeNull();
  // The ways on: fix it and check, connect another provider, or go on.
  await button(view, "Add more");
  expect((await button(view, "Continue")).disabled).toBe(false);

  // Still out of credit: it goes on saying so.
  fireEvent.click(await button(view, "Check again"));
  await waitFor(() => expect(server.checks).toBe(1));
  expect((await button(view, "Check again")).disabled).toBe(false);
  await view.findByText(detail);

  server.fixed = true;
  fireEvent.click(await button(view, "Check again"));
  await view.findByRole("heading", { name: "Your AI is connected" });
  expect(view.queryByText(detail)).toBeNull();
  expect(view.queryByRole("button", { name: "Check again" })).toBeNull();
});
