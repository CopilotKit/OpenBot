import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RecordOnboardingEventBody } from "@/lib/api/generated/product-events/product-events.zod";
import { clearOnboardingAttempts } from "@/lib/onboarding/attempt";
import { asValue, trackOnboarding } from "@/lib/onboarding/telemetry";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * What onboarding tells the server, for PostHog (recordOnboardingEvent, docs/TELEMETRY.md): every
 * step shown and left, with how and how long; each step's own moments; and never anything the
 * person typed.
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
  clearOnboardingAttempts();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

type Server = ReturnType<typeof serveOnboarding>;
const reports = (server: Server) =>
  server.onboardingEvents.map((event) =>
    RecordOnboardingEventBody.parse(event.body),
  );
const named = (server: Server, step: string, action: string) =>
  reports(server).filter(
    (report) => report.step === step && report.action === action,
  );
const button = (view: OnboardingView, name: string) =>
  view.findByRole("button", { name }) as Promise<HTMLButtonElement>;

test("each step is shown with where it sits and who is onboarding, and left with how and how long", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  await waitFor(() => expect(named(server, "about", "shown")).toHaveLength(1));
  expect(named(server, "about", "shown")[0]?.properties).toMatchObject({
    edition: "team",
    role: "member",
    inDesktop: false,
    returning: false,
  });
  const place = named(server, "about", "shown")[0]?.properties as {
    position: number;
    total: number;
  };
  expect(place.position).toBeGreaterThan(0);
  expect(place.total).toBeGreaterThanOrEqual(place.position);

  fireEvent.click(await button(view, "Continue"));
  await waitFor(() => expect(named(server, "about", "left")).toHaveLength(1));
  expect(named(server, "about", "left")[0]?.properties).toMatchObject({
    way: "continue",
  });
  expect(
    typeof (
      named(server, "about", "left")[0]?.properties as
        | Record<string, unknown>
        | undefined
    )?.secondsOnStep,
  ).toBe("number");
  expect(named(server, "about", "saved")[0]?.properties).toMatchObject({
    nameChanged: false,
    organizationRenamed: false,
  });

  const second = (view.router.state.location.search as { step: string }).step;
  await waitFor(() => expect(named(server, second, "shown")).toHaveLength(1));
  fireEvent.click(await button(view, "Back"));
  await atStep(view, "about");
  await waitFor(() =>
    expect(named(server, second, "left")[0]?.properties).toMatchObject({
      way: "back",
    }),
  );
  await waitFor(() => expect(named(server, "about", "shown")).toHaveLength(2));
});

test("an attempt follows saved progress and expires when the wizard is reopened after a pause", async () => {
  const now = spyOn(Date, "now");
  const time = Date.now();
  now.mockReturnValue(time);
  try {
    const server = serveOnboarding("cloud-member", { user: { step: 11 } });
    const first = openOnboarding("/onboarding");
    await waitFor(() =>
      expect(named(server, "about", "shown")).toHaveLength(1),
    );
    const attempt = (
      named(server, "about", "shown")[0]?.properties as
        | Record<string, unknown>
        | undefined
    )?.onboardingAttemptId;
    expect(attempt).toEqual(expect.any(String));
    first.unmount();

    const resumed = openOnboarding("/onboarding");
    await waitFor(() =>
      expect(named(server, "about", "shown")).toHaveLength(2),
    );
    expect(named(server, "about", "shown")[1]?.properties).toMatchObject({
      onboardingAttemptId: attempt,
      onboardingVersion: "split_v1",
      resumed: true,
    });
    resumed.unmount();

    now.mockReturnValue(time + 31 * 60 * 1000);
    openOnboarding("/onboarding");
    await waitFor(() =>
      expect(named(server, "about", "shown")).toHaveLength(3),
    );
    const restarted = named(server, "about", "shown")[2]?.properties as Record<
      string,
      unknown
    >;
    expect(restarted).toMatchObject({
      onboardingAttemptId: expect.any(String),
      resumed: true,
    });
    expect(restarted.onboardingAttemptId).not.toBe(attempt);
  } finally {
    now.mockRestore();
  }
});

test("Skip for now on Your AI is reported as skipped", async () => {
  const server = serveOnboarding("company-member", {
    personalAi: { uses: "none", required: false, available: true },
  });
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await button(view, "Skip for now"));
  await waitFor(() => expect(named(server, "ai", "skipped")).toHaveLength(1));
  await waitFor(() =>
    expect(named(server, "ai", "left")[0]?.properties).toMatchObject({
      way: "continue",
    }),
  );
});

test("an owner choosing who the AI is for, after the provider, is reported with the provider", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=ai");
  fireEvent.click(await button(view, "Claude"));
  fireEvent.click(await button(view, "Everyone at Acme"));
  await waitFor(() =>
    expect(named(server, "ai", "scope_chosen")).toMatchObject([
      {
        step: "ai",
        action: "scope_chosen",
        properties: { scope: "organization" },
        provider: "anthropic",
      },
    ]),
  );
});

test("a suggestion started is named by our own words and its place; the person's typed words never leave", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=task");
  const box = await waitFor(
    () => {
      const found = view.container.querySelector<HTMLElement>(
        '[data-first-task-box] [role="textbox"]',
      );
      if (!found) throw new Error("no box");
      return found;
    },
    { timeout: 3_000 },
  );
  const user = userEvent.setup({ document: box.ownerDocument });
  await user.click(box);
  await user.keyboard("Find me a dentist near Maya Lopez");
  await user.click(view.getByLabelText("Send message"));
  await waitFor(() => expect(named(server, "task", "sent")).toHaveLength(1));
  expect(named(server, "task", "sent")[0]?.properties).toMatchObject({
    source: "typed",
    wordCount: 7,
  });
  const submission = named(server, "task", "sent")[0]?.properties;
  expect(submission?.onboardingAttemptId).toEqual(expect.any(String));
  expect(submission?.runId).toEqual(expect.any(String));
  await waitFor(() => expect(view.router.state.location.pathname).toBe("/"));
  expect(view.router.state.location.state).toMatchObject({
    firstTaskRun: {
      runId: submission?.runId,
      onboardingAttemptId: submission?.onboardingAttemptId,
      onboardingVersion: "split_v1",
    },
  });
  expect(server.completionReports).toEqual([
    {
      attemptId: submission?.onboardingAttemptId ?? null,
      version: "split_v1",
    },
  ]);
  const everything = JSON.stringify(reports(server)).toLowerCase();
  for (const typed of ["dentist", "maya", "lopez"])
    expect(everything).not.toContain(typed);
  await waitFor(() =>
    expect(named(server, "task", "left")[0]?.properties).toMatchObject({
      way: "finish",
    }),
  );
});

test("an app added by its address is reported as custom, never by the id its admin typed", async () => {
  const server = serveOnboarding("cloud-member", {
    apps: {
      servers: [
        {
          id: "acme-client-crm",
          title: "Acme Client CRM",
          provenance: "custom",
          signIn: true,
          dynamicClient: true,
        },
      ],
      catalogue: [],
    },
  });
  const original = window.open;
  window.open = (() => null) as typeof window.open;
  try {
    const view = openOnboarding("/onboarding?step=apps");
    fireEvent.click(
      await view.findByRole("button", { name: /^Acme Client CRM/ }),
    );
    await waitFor(() =>
      expect(named(server, "apps", "app_pressed")).toHaveLength(1),
    );
    expect(named(server, "apps", "app_pressed")[0]?.properties).toMatchObject({
      app: "custom",
    });
    const everything = JSON.stringify(reports(server)).toLowerCase();
    expect(everything).not.toContain("acme");
  } finally {
    window.open = original;
  }
});

test("a fact left undefined is not sent, and Your AI's fields only where given", async () => {
  const server = serveOnboarding("cloud-member");
  await trackOnboarding("apps", "failed", { app: "gmail", reason: undefined });
  await trackOnboarding(
    "ai",
    "connect_failed",
    { reason: "sign_in_failed" },
    { connects: "personal", provider: "openai", login: null },
  );
  expect(reports(server)).toEqual([
    {
      step: "apps",
      action: "failed",
      properties: { app: "gmail", onboardingVersion: "split_v1" },
    },
    {
      step: "ai",
      action: "connect_failed",
      properties: { reason: "sign_in_failed", onboardingVersion: "split_v1" },
      connects: "personal",
      provider: "openai",
    },
  ]);
  expect(asValue("Triage my inbox")).toBe("triage_my_inbox");
  expect(asValue("Google Calendar")).toBe("google_calendar");
});
