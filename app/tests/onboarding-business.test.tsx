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
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Book a demo opens the calendar beside the offer. Not now moves on from either state. After
 * booking, Continue moves on. If the calendar fails, Open booking page opens it in a new tab.
 */

/** Open booking page opens the OpenBot for Business page, with its booking calendar. */
const OPENBOT_FOR_BUSINESS = "https://open.bot/business";
/** The calendar Book a demo embeds, as onboarding asks for it. */
const BOOKING_CALENDAR =
  "https://calendly.com/d/dwfr-k64-8d2/openbot-for-business?embed_domain=localhost%3A3010&embed_type=Inline&hide_event_type_details=1&hide_gdpr_banner=1&utm_source=openbot_app&utm_medium=in_app&utm_content=onboarding";

// The booking calendar's frame keeps its address but never fetches it: no test reaches Calendly.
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
let originalOpen: typeof window.open;
let opened: unknown[][];
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  originalOpen = window.open;
  opened = [];
  window.open = ((...args: unknown[]) => {
    opened.push(args);
    return null;
  }) as typeof window.open;
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
});
afterEach(() => {
  cleanup();
  window.open = originalOpen;
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const calendar = (view: OnboardingView) =>
  waitFor(() => {
    const found = view.container.querySelector<HTMLIFrameElement>(
      'iframe[title="Booking calendar"]',
    );
    if (!found) throw new Error("no booking calendar");
    return found;
  });
const buttons = (view: OnboardingView) =>
  [...view.container.querySelectorAll("button")].map(
    (button) => button.textContent,
  );

async function arrive() {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=business");
  await view.findByRole("heading", {
    level: 1,
    name: "Bring OpenBot to your organization",
  });
  await view.findByRole("button", { name: "Not now" });
  return view;
}

test("the Business offer keeps the workspace with the prism behind it", async () => {
  const view = await arrive();
  const card = view.container.querySelector("[data-business-offer]");
  if (!card) throw new Error("no card");
  const workspace = view.container.querySelector("[data-workspace-preview]");
  if (!workspace) throw new Error("no workspace preview");
  expect(workspace.closest("[inert]")).not.toBeNull();
  expect(workspace.textContent).toContain("Your first connector");
  expect(workspace.textContent).toContain("Activity");
  expect(workspace.textContent).not.toContain("Your OpenBot, so far");
  expect(workspace.textContent).not.toContain("OpenBot for Business");
  const light = workspace.querySelector(
    "[data-business-art] canvas",
  )?.parentElement;
  expect(light?.getAttribute("aria-hidden")).toBe("true");
  expect(card.textContent).toContain("OpenBot for Business");
  await view.findByText(/Run OpenBot on your own infrastructure/);
  expect(buttons(view)).toEqual(["Back", "Not now", "Book a demo"]);
  expect(view.container.querySelector("iframe")).toBeNull();
});

test("the business offer stays usable when WebGL2 is unavailable", async () => {
  const getContext = spyOn(
    HTMLCanvasElement.prototype,
    "getContext",
  ).mockImplementation(() => {
    throw new Error("Canvas rendering unavailable");
  });
  try {
    const view = await arrive();
    expect(getContext.mock.calls.some(([kind]) => kind === "webgl2")).toBe(
      true,
    );
    expect(view.getByRole("button", { name: "Book a demo" })).toBeDefined();
  } finally {
    getContext.mockRestore();
  }
});

test("booking keeps its controls with the offer and the prism behind the calendar", async () => {
  const view = await arrive();
  const prism = view.container.querySelector("[data-business-art] canvas");
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  expect((await calendar(view)).getAttribute("src")).toBe(BOOKING_CALENDAR);
  expect(prism).not.toBeNull();
  expect(view.container.querySelector("[data-business-art] canvas")).toBe(
    prism,
  );
  for (const name of ["Back", "Not now"]) {
    expect(
      view.getByRole("button", { name }).closest("[data-business-offer]"),
    ).not.toBeNull();
  }
  expect(buttons(view)).toEqual(["Back", "Not now"]);
});

test("Back from booking returns to the Business offer", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  await calendar(view);
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  expect(
    view.container.querySelector(
      "[data-workspace-preview] [data-business-art]",
    ),
  ).not.toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await atStep(view, "task");
});

test("Not now moves on without opening anything", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await atStep(view, "task");
  expect(opened).toEqual([]);
});

test("a booking made in the calendar turns Not now into Continue", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  const frame = await calendar(view);
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { event: "calendly.event_scheduled", payload: {} },
        origin: "https://calendly.com",
        source: frame.contentWindow,
      }),
    );
  });
  await waitFor(() => expect(buttons(view)).toEqual(["Continue"]));
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Continue" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Continue" }));
  await atStep(view, "task");
});

test("a calendar that can't load brings the card back with Open booking page, which opens the business page in a new tab and moves on", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  fireEvent.error(await calendar(view));
  await view.findByText(
    "Couldn't load the calendar. Open the booking page in your browser.",
  );
  expect(view.container.querySelector("iframe")).toBeNull();
  expect(view.container.querySelector("[data-business-offer]")).not.toBeNull();
  expect(buttons(view)).toEqual(["Back", "Not now", "Open booking page"]);
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Open booking page" }),
  );
  fireEvent.click(view.getByRole("button", { name: "Open booking page" }));
  expect(opened).toEqual([
    [OPENBOT_FOR_BUSINESS, "_blank", "noopener,noreferrer"],
  ]);
  await atStep(view, "task");
});

test("onboarding's analytics: the calendar opened, closed with Back, and Not now", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=business");
  const told = (action: string) =>
    server.onboardingEvents.filter(
      ({ body }) => body.step === "business" && body.action === action,
    );
  fireEvent.click(await view.findByRole("button", { name: "Book a demo" }));
  await calendar(view);
  await waitFor(() => expect(told("demo_opened")).toHaveLength(1));
  fireEvent.click(await view.findByRole("button", { name: "Back" }));
  await waitFor(() => expect(told("calendar_closed")).toHaveLength(1));
  fireEvent.click(await view.findByRole("button", { name: "Not now" }));
  await waitFor(() => expect(told("not_now")).toHaveLength(1));
});
