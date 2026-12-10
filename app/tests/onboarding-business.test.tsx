import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * OpenBot for Business, for somebody trying OpenBot alone: what it adds, with Book a demo and Not
 * now. Book a demo opens the booking calendar in the step; once a call is booked Not now reads
 * Continue. A calendar that can't load gives Book a call, which opens the business page in a new tab.
 */

/** Book a call opens the OpenBot for Business page, with its booking calendar. */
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
  await view.findByRole("heading", { level: 1, name: "OpenBot for Business" });
  await view.findByRole("button", { name: "Not now" });
  return view;
}

test("what it adds comes first, with Book a demo and Not now, and no calendar yet", async () => {
  const view = await arrive();
  await view.findByText(/Bring OpenBot to your whole organization/);
  expect(buttons(view)).toEqual(["Book a demo", "Not now"]);
  expect(view.container.querySelector("iframe")).toBeNull();
});

test("Book a demo opens the calendar in the step, and Not now is the only way on", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  expect((await calendar(view)).getAttribute("src")).toBe(BOOKING_CALENDAR);
  expect(buttons(view)).toEqual(["Not now"]);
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
  fireEvent.click(view.getByRole("button", { name: "Continue" }));
  await atStep(view, "task");
});

test("a calendar that can't load gives Book a call, which opens the business page in a new tab and moves on", async () => {
  const view = await arrive();
  fireEvent.click(view.getByRole("button", { name: "Book a demo" }));
  fireEvent.error(await calendar(view));
  await view.findByText(
    "Couldn't load the calendar. Book a call opens it in your browser.",
  );
  expect(view.container.querySelector("iframe")).toBeNull();
  expect(buttons(view)).toEqual(["Book a call", "Not now"]);
  fireEvent.click(view.getByRole("button", { name: "Book a call" }));
  expect(opened).toEqual([
    [OPENBOT_FOR_BUSINESS, "_blank", "noopener,noreferrer"],
  ]);
  await atStep(view, "task");
});
