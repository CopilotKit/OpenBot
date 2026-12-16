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
    "OpenBot's Bots can create routines, learn from past interactions and do proactive work on your behalf.",
  );
  await view.findByRole("heading", { name: "Connect your apps" });
  const apps = await grid(view);
  expect(apps.className).toContain("sm:grid-cols-2");
  expect(
    [...apps.querySelectorAll("[data-app]")].map((each) => each.textContent),
  ).toEqual(["Gmail", "Slack"]);
});

test("as in the prototype: as wide as every other step, its icons, and Connect at each card's end", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=apps");
  const apps = await grid(view);
  // The stage's column: the same 32rem as every other step, not a wider one.
  const column = apps.closest(".mx-auto");
  expect(column?.className).toContain("max-w-lg");
  expect(column?.className).not.toContain("max-w-3xl");
  // Routines repeat, learning looks back, proactive work is a bolt.
  const sentence = await view.findByText(
    "OpenBot's Bots can create routines, learn from past interactions and do proactive work on your behalf.",
  );
  const line = sentence.closest("[data-apps-description]")!;
  expect(
    [...line.querySelectorAll("svg")].map((icon) =>
      (icon.getAttribute("class") ?? "")
        .split(/\s+/)
        .find((name) => name.startsWith("icon-")),
    ),
  ).toEqual(["icon-repeat", "icon-history", "icon-bolt"]);
  for (const icon of line.querySelectorAll("svg")) {
    expect(icon.parentElement?.classList.contains("text-white")).toBe(true);
    expect(icon.getAttribute("stroke-width")).toBe("2");
  }
  expect((await card(view, "Gmail")).textContent).toMatch(/Connect$/);
});

test("without memory the line leaves out learning", async () => {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=apps");
  await view.findByText(
    "OpenBot's Bots can create routines and do proactive work on your behalf.",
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
