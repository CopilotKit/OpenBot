import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import {
  BOOKING_CALENDAR_ORIGIN,
  BUSINESS_URL,
} from "../../shared/openbot-for-business";
import { mockModuleForThisFile } from "./moduleMock";

// Keep the shared marks component real: replacing it would leak into later window tests.
await mockModuleForThisFile("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ id, name }: { id: string; name: string }) => (
    <img alt={name} data-mark={id} />
  ),
}));
const { BusinessBooker } = await import("./BusinessBooker");

beforeAll(() =>
  GlobalRegistrator.register({
    settings: {
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ request, window }) =>
            new URL(request.url).hostname === "calendly.com"
              ? new window.Response("<!doctype html><title></title>", {
                  headers: { "content-type": "text/html" },
                })
              : undefined,
        },
      },
    },
  }),
);
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function calendly(
  frame: HTMLIFrameElement,
  height: number,
  origin = BOOKING_CALENDAR_ORIGIN,
  source = frame.contentWindow,
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin,
        source,
        data: { event: "calendly.page_height", payload: { height } },
      }),
    );
  });
}

/*
 * Dogfooding (Sam, Dec 28): the first screen's OpenBot for Business page was a wall of text, with
 * the calendar one click away behind Book a demo. The calendar is on the page now, in a surface
 * that keeps its place through loading, ready and failure, with the three rows under it.
 */
test("the page shows the calendar with no click, the three rows under it, and no wall of features", () => {
  const view = render(<BusinessBooker way="cloud" />);
  const frame = view.getByTitle("Booking calendar") as HTMLIFrameElement;
  const surface = frame.closest(".business-calendar .setup-booking-surface");
  expect(surface).not.toBeNull();
  const rows = view.getAllByRole("heading", { level: 3 });
  expect(rows).toHaveLength(3);
  for (const row of rows)
    expect(
      frame.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  expect(view.queryByRole("list", { name: "Everything it adds" })).toBeNull();
  expect(view.queryByRole("button", { name: "Book a demo" })).toBeNull();
  expect(view.queryByRole("button", { name: "Back" })).toBeNull();
  expect(view.getByRole("status").textContent).toContain(
    "Loading available times…",
  );
  calendly(frame, 640, "https://example.com");
  expect(view.getByRole("status")).toBeTruthy();
  calendly(frame, 640, BOOKING_CALENDAR_ORIGIN, window);
  expect(view.getByRole("status")).toBeTruthy();
  calendly(frame, 640);
  expect(view.queryByRole("status")).toBeNull();
  expect(frame.style.height).toBe("640px");
  act(() => frame.dispatchEvent(new Event("error")));
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  expect(view.container.querySelector(".setup-booking-surface")).toBe(surface);
  expect(surface?.contains(view.getByRole("status"))).toBe(true);
  expect(
    view.getByRole("link", { name: "Book a demo" }).getAttribute("href"),
  ).toBe(BUSINESS_URL);
  expect(view.getAllByRole("heading", { level: 3 })).toHaveLength(3);
});

test("card booking keeps reported calendar heights without opting into page geometry", () => {
  const view = render(<BusinessBooker layout="card" />);
  const frame = view.getByTitle("Booking calendar") as HTMLIFrameElement;
  expect(view.container.querySelector(".setup-layout")).toBeNull();
  expect(frame.style.height).toBe("700px");
  calendly(frame, 640);
  expect(frame.style.height).toBe("640px");
  calendly(frame, 2000);
  expect(frame.style.height).toBe("1400px");
});

test("offline, the page offers Book a demo in the browser where the calendar would be, and keeps the rows", () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: false,
  });
  try {
    const view = render(<BusinessBooker way="cloud" />);
    const surface = view.container.querySelector(
      ".business-calendar .setup-booking-surface",
    );
    expect(surface).not.toBeNull();
    expect(view.queryByTitle("Booking calendar")).toBeNull();
    expect(surface?.contains(view.getByRole("status"))).toBe(true);
    const link = view.getByRole("link", { name: "Book a demo" });
    expect(surface?.contains(link)).toBe(true);
    expect(link.getAttribute("href")).toBe(BUSINESS_URL);
    expect(view.getAllByRole("heading", { level: 3 })).toHaveLength(3);
  } finally {
    if (descriptor) Object.defineProperty(navigator, "onLine", descriptor);
    else Reflect.deleteProperty(navigator, "onLine");
  }
});
