import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render } from "@testing-library/react";
import {
  BOOKING_CALENDAR_ORIGIN,
  BUSINESS_URL,
} from "../../shared/openbot-for-business";

// Keep the shared marks component real: replacing it would leak into later window tests.
mock.module("./Mark", () => ({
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

test("the page's calendar is inline under its two ways on, and follows its height until it fails", () => {
  const view = render(
    <BusinessBooker way="self-hosted" onConnect={() => {}} />,
  );
  // The two ways on, then Book a demo with the calendar right in the page.
  expect(
    view
      .getByRole("link", { name: /^Open the setup guide/ })
      .getAttribute("href"),
  ).toBe("https://open.bot/resources/enterprise-agent-guide");
  expect(view.getByRole("button", { name: "Connect to it" })).toBeTruthy();
  expect(
    view.getByRole("heading", { name: "Book a demo or a live setup session" }),
  ).toBeTruthy();
  expect(view.getByRole("status").textContent).toContain(
    "Loading available times…",
  );
  const frame = view.getByTitle("Booking calendar") as HTMLIFrameElement;
  expect(view.container.querySelector(".setup-layout")).toBeNull();
  expect(frame.style.height).toBe("700px");
  calendly(frame, 640, "https://example.com");
  expect(view.getByRole("status")).toBeTruthy();
  calendly(frame, 640, BOOKING_CALENDAR_ORIGIN, window);
  expect(view.getByRole("status")).toBeTruthy();
  calendly(frame, 26);
  expect(view.getByRole("status")).toBeTruthy();
  calendly(frame, 640);
  expect(view.queryByRole("status")).toBeNull();
  expect(frame.style.height).toBe("640px");
  // A calendar that fails gives way to Book a demo in the browser, in its place.
  act(() => frame.dispatchEvent(new Event("error")));
  expect(view.queryByTitle("Booking calendar")).toBeNull();
  expect(
    view.getByRole("link", { name: "Book a demo" }).getAttribute("href"),
  ).toBe(BUSINESS_URL);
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

test("offline, the page offers Book a demo in the browser where the calendar would be", () => {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: false,
  });
  try {
    const view = render(<BusinessBooker way="self-hosted" />);
    expect(view.queryByTitle("Booking calendar")).toBeNull();
    const fallback = view.container.querySelector(".book-a-demo-fallback");
    expect(fallback?.contains(view.getByRole("status"))).toBe(true);
    expect(
      fallback?.contains(view.getByRole("link", { name: "Book a demo" })),
    ).toBe(true);
    // Without a way to connect, its card isn't there.
    expect(view.queryByRole("button", { name: "Connect to it" })).toBeNull();
  } finally {
    if (descriptor) Object.defineProperty(navigator, "onLine", descriptor);
    else Reflect.deleteProperty(navigator, "onLine");
  }
});
