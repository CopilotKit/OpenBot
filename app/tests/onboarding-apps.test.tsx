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
import { BRAND_MARK } from "@/components/onboarding/brand-marks";
import { readConsentHandoff } from "@/lib/plugins/consent-handoff";
import { queryClient } from "@/query-client";
import { popularCloudApps } from "./apps-api";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Your apps: what this OpenBot's Bots do, "Bots work better with your apps", then up to ten app
 * cards in two columns. A press opens the app's sign-in in a new tab, this tab stays, and the card
 * says Connected once the server lists the connection. Continue is always there: apps are optional.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
let originalOpen: typeof window.open;
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  originalOpen = window.open;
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
  window.open = originalOpen;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

/** Stands in for the browser's tabs: where each claimed tab was sent, or null when blocked. */
function tabs({ allowed = true }: { allowed?: boolean } = {}) {
  const sentTo: string[] = [];
  let claimed = 0;
  window.open = (() => {
    claimed += 1;
    if (!allowed) return null;
    return {
      closed: false,
      opener: {},
      location: { replace: (url: string) => sentTo.push(url) },
      close: () => {},
    } as unknown as Window;
  }) as typeof window.open;
  return { sentTo, claimed: () => claimed };
}

const grid = (view: OnboardingView) =>
  waitFor(() => {
    const found = view.container.querySelector<HTMLElement>("[data-apps]");
    if (!found) throw new Error("no apps");
    return found;
  });
const card = (view: OnboardingView, title: string) =>
  view.findByRole("button", { name: new RegExp(`^${title}`) });

test("the lines say what Bots do here, then the apps in two columns", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=apps");
  await view.findByText(
    "Your Bots can run routines, learn from past work and watch your apps for updates.",
  );
  await view.findByRole("heading", { name: "Connect your apps" });
  const apps = await grid(view);
  expect(apps.className).toContain("sm:grid-cols-2");
  expect(
    [...apps.querySelectorAll("[data-app]")].map((each) => each.textContent),
  ).toEqual(["Gmail", "Slack"]);
});

test("app tiles show their status and the scope of what Bots can do", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=apps");
  const apps = await grid(view);
  // The split form has the same measure on every setup screen.
  const column = apps.closest(".m-auto");
  expect(column?.className).toContain("max-w-md");
  const description = await view.findByText(
    "Your Bots can run routines, learn from past work and watch your apps for updates.",
  );
  expect(description.closest("[data-apps-description]")).toBeDefined();
  expect((await card(view, "Gmail")).textContent).toContain("Not connected");
});

test("without memory the line leaves out learning", async () => {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=apps");
  await view.findByText(
    "Your Bots can run routines and watch your apps for updates.",
  );
});

test("a press opens the sign-in in a new tab, and the card says Connected once it is", async () => {
  const server = serveOnboarding("cloud-member");
  const browser = tabs();
  const view = openOnboarding("/onboarding?step=apps");
  fireEvent.click(await card(view, "Gmail"));
  expect(browser.claimed()).toBe(1);
  await waitFor(() => expect(server.connects).toEqual(["composio-gmail"]));
  await waitFor(() => expect(browser.sentTo).toHaveLength(1));
  expect((await card(view, "Gmail")).textContent).toContain(
    "Finish in the other tab",
  );
  // Still on the step.
  await atStep(view, "apps");

  server.state.connected.push("composio-gmail");
  await queryClient.invalidateQueries();
  await waitFor(async () =>
    expect((await card(view, "Gmail")).textContent).toContain("Connected"),
  );
  expect((await card(view, "Slack")).textContent).not.toContain("Connected");
  const preview = view.container.querySelector("[data-workspace-preview]");
  expect(preview?.textContent).toContain("Gmail connected");
  expect(preview?.textContent).not.toContain("Slack connected");
});

test("a blocked tab offers the sign-in as a link, whose page notes the way back to this step", async () => {
  serveOnboarding("cloud-member");
  tabs({ allowed: false });
  const view = openOnboarding("/onboarding?step=apps");
  fireEvent.click(await card(view, "Gmail"));
  const link = await view.findByRole("link", {
    name: "Open Gmail's sign-in",
  });
  expect(link.getAttribute("target")).toBe("_blank");
  // OpenBot's own step before the sign-in, which writes the way back into the tab it opens in.
  const href = new URL(link.getAttribute("href") ?? "");
  expect(href.pathname).toBe("/connecting");
  // The window's own address: this test's router keeps the step in memory, the app's in it.
  expect(
    readConsentHandoff(decodeURIComponent(href.hash.slice(1)))?.back,
  ).toEqual({
    app: "composio-gmail",
    path: `${window.location.pathname}${window.location.search}`,
  });
});

test("Continue is always there, with nothing connected", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=apps");
  const next = (await view.findByRole("button", {
    name: "Continue",
  })) as HTMLButtonElement;
  expect(next.disabled).toBe(false);
  fireEvent.click(next);
  await atStep(view, "preferences");
  expect(server.connects).toEqual([]);
});

test("a fresh Cloud organization gets the ten popular apps and adds one only when pressed", async () => {
  const server = serveOnboarding("cloud-member", {
    user: { role: "owner" },
    apps: {
      servers: [],
      catalogue: [
        { key: "notion", title: "Notion", auth: "user-oauth", oneStep: true },
      ],
      composioConfigured: true,
      directory: [...popularCloudApps].reverse(),
    },
  });
  const browser = tabs();
  const view = openOnboarding("/onboarding?step=apps");
  const apps = await grid(view);
  expect(
    [...apps.querySelectorAll("[data-app]")].map((app) => app.textContent),
  ).toEqual(popularCloudApps.map(({ name }) => name));
  expect(server.addedApps).toEqual([]);
  expect(server.connects).toEqual([]);

  fireEvent.click(await card(view, "Google Calendar"));
  expect(browser.claimed()).toBe(1);
  await waitFor(() =>
    expect(server.addedApps).toEqual(["directory:googlecalendar"]),
  );
  await waitFor(() =>
    expect(server.connects).toEqual(["composio-googlecalendar"]),
  );
  await waitFor(() => expect(browser.sentTo).toHaveLength(1));
  await queryClient.invalidateQueries();
  expect((await card(view, "Google Calendar")).textContent).toContain(
    "Finish in the other tab",
  );
  server.state.connected.push("composio-googlecalendar");
  await queryClient.invalidateQueries();
  await waitFor(async () =>
    expect((await card(view, "Google Calendar")).textContent).toContain(
      "Connected",
    ),
  );
  expect(apps.querySelectorAll("[data-app]")).toHaveLength(10);
});

test("Cloud members get the popular sign-ins when apps are open", async () => {
  serveOnboarding("cloud-member", {
    appsLockedDown: false,
    apps: {
      servers: [],
      composioConfigured: true,
      directory: popularCloudApps,
    },
  });
  const view = openOnboarding("/onboarding?step=apps");
  expect((await grid(view)).querySelectorAll("[data-app]")).toHaveLength(10);
});

test("Cloud members with locked-down apps see only the apps already added", async () => {
  const server = serveOnboarding("cloud-member");
  server.state.apps = {
    ...server.state.apps,
    composioConfigured: true,
    directory: popularCloudApps,
  };
  const view = openOnboarding("/onboarding?step=apps");
  expect(
    [...(await grid(view)).querySelectorAll("[data-app]")].map(
      (app) => app.textContent,
    ),
  ).toEqual(["Gmail", "Slack"]);
});

/** The picture a card draws, or null where it draws a letter. */
const pictureOf = async (view: OnboardingView, title: string) =>
  (await card(view, title)).querySelector("img")?.getAttribute("src") ?? null;

test("an app among the ten that isn't added yet draws its own mark, not a letter", async () => {
  // An admin, who may add an app from the catalogue, with an AI so nothing holds them on Your AI.
  serveOnboarding("company-admin", {
    apps: {
      servers: [],
      catalogue: [
        { key: "slack", title: "Slack", auth: "user-oauth", oneStep: true },
      ],
    },
  });
  const view = openOnboarding("/onboarding?step=apps");
  expect(await pictureOf(view, "Slack")).toBe(BRAND_MARK.slack);
});

test("an added app among the ten draws its own mark, not the server's logo", async () => {
  serveOnboarding("cloud-member", {
    apps: {
      servers: [
        {
          id: "composio-gmail",
          title: "Gmail",
          logo: "https://logos.test/gmail.png",
          provenance: "composio",
          accountMode: "personal",
        },
      ],
      catalogue: [],
    },
  });
  const view = openOnboarding("/onboarding?step=apps");
  expect(await pictureOf(view, "Gmail")).toBe(BRAND_MARK.gmail);
});

test("an app outside the ten keeps the server's logo, or its letter", async () => {
  serveOnboarding("cloud-member", {
    apps: {
      servers: [
        {
          id: "composio-asana",
          title: "Asana",
          provenance: "composio",
          accountMode: "personal",
        },
        {
          id: "composio-trello",
          title: "Trello",
          logo: "https://logos.test/trello.png",
          provenance: "composio",
          accountMode: "personal",
        },
      ],
      catalogue: [],
    },
  });
  const view = openOnboarding("/onboarding?step=apps");
  expect(await pictureOf(view, "Asana")).toBeNull();
  expect((await card(view, "Asana")).textContent).toContain("A");
  expect(await pictureOf(view, "Trello")).toBe("https://logos.test/trello.png");
});
