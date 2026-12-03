import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { ComputerView } from "@/components/computer/computer-view";
import { settleReactWork } from "./settle-react-work";

/**
 * The Bot's screen, opened full size, has a button that closes it.
 *
 * A live view fills the window, so the strip of backdrop around it is a few pixels wide, and that
 * backdrop does nothing while the person has the wheel. Escape was the only way out, and nothing on
 * screen said so. A person watching a Bot work had no visible way back to the conversation.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
    queueMicrotask(() => this.onopen?.());
  }

  send() {}

  close() {
    this.readyState = SocketDouble.CLOSED;
  }
}

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;
// Prototypes outlive this file: bun runs every test file in one process.
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
let originalDecode: typeof HTMLImageElement.prototype.decode;

beforeAll(() => {
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  originalIntersectionObserver = globalThis.IntersectionObserver;
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  originalDecode = HTMLImageElement.prototype.decode;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  // Without an observer the preview counts as on screen.
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  HTMLImageElement.prototype.decode = () => Promise.resolve();
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
    clearRect: () => undefined,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

// The screen refetches every 10ms, so its last renders are still posted when the last test ends.
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  if (originalIntersectionObserver) {
    globalThis.IntersectionObserver = originalIntersectionObserver;
  }
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  HTMLImageElement.prototype.decode = originalDecode;
  GlobalRegistrator.unregister();
});

function renderWithQueries(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

const frame = () =>
  Response.json({
    base64: "AAAA",
    width: 320,
    height: 200,
    capturedAt: new Date(0).toISOString(),
    url: "https://example.com",
  });

/** What handing the wheel back sent, as `METHOD path`. */
let released: string[] = [];

/** What taking the wheel sent, as `METHOD path`. */
let taken: string[] = [];

/** The person's own take of the wheel, which handing it back names. */
const TAKEN = {
  id: "request-1",
  reason: "I want to take control of the browser.",
  source: "manual",
  status: "taken",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  expiresAt: new Date(60_000).toISOString(),
};

/** A server holding the wheel where `holder` says, with a screen to show, that hands the wheel over when asked. */
function serve(start: "bot" | "human") {
  let holder = start;
  released = [];
  taken = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith("/screenshot")) return frame();
    if (path.endsWith("/control/release")) {
      released.push(`${init?.method ?? "GET"} ${path}`);
      holder = "bot";
    }
    // A take asks first, and takes by the asking's id.
    if (path.endsWith("/control/request")) {
      return Response.json({
        holder,
        since: new Date(0).toISOString(),
        requested: false,
        request: { ...TAKEN, status: "pending" },
      });
    }
    if (path.endsWith("/control/take")) {
      taken.push(`${init?.method ?? "GET"} ${path}`);
      holder = "human";
    }
    if (
      path.endsWith("/control") ||
      path.endsWith("/control/release") ||
      path.endsWith("/control/take")
    ) {
      return Response.json({
        holder,
        since: new Date(0).toISOString(),
        requested: false,
        ...(holder === "human" ? { request: TAKEN } : {}),
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

async function openFullSize() {
  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  await view.findByAltText("What the Bot is looking at");
  fireEvent.click(view.getByLabelText("Open the Bot's screen full size"));
  await view.findByRole("dialog", { name: "The Bot's screen" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

/** The close button a person can see: Close in the browser's own frame, not the backdrop behind it. */
function closeButton(view: Awaited<ReturnType<typeof openFullSize>>) {
  const button = view.getByRole("button", { name: "Close the Bot's screen" });
  expect(button.querySelector("svg")).not.toBeNull();
  return button;
}

test("watching a Bot work, the close button takes the person back", async () => {
  serve("bot");
  const view = await openFullSize();

  fireEvent.click(closeButton(view));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
});

/** The dimmed app around the window, which a click closes. */
function backdrop(view: Awaited<ReturnType<typeof openFullSize>>) {
  const dialog = view.getByRole("dialog", { name: "The Bot's screen" });
  const behind = dialog.querySelector("button[aria-hidden]");
  if (!behind) throw new Error("No backdrop behind the Bot's screen");
  return behind as HTMLButtonElement;
}

test("watching a Bot work, a click on the app around the window takes the person back", async () => {
  serve("bot");
  const view = await openFullSize();

  fireEvent.click(backdrop(view));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
});

test("with the wheel in the person's hands, Close asks first, and Keep control takes them back with it", async () => {
  serve("human");
  const view = await openFullSize();
  await view.findAllByText(/You have control/);

  fireEvent.click(closeButton(view));

  // Asked, not closed: the Bot can't carry on until it has the wheel back. The screen is under the question, hidden
  // from a screen reader while it is asked, as a modal's background is.
  await view.findByRole("dialog", { name: "You still have control" });
  expect(
    document.querySelector('[aria-label="The Bot\'s screen"]'),
  ).not.toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Keep control" }));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
  // Keeping it never hands the wheel back, so the Bot is still waiting on them, and the small view says so.
  expect(released).toEqual([]);
  expect(
    view.getByText(/The Bot waits until you hand it back\./),
  ).toBeDefined();
});

test("with the wheel in the person's hands, a click outside asks too, and Hand back gives it back and closes", async () => {
  serve("human");
  const view = await openFullSize();
  await view.findAllByText(/You have control/);

  fireEvent.click(backdrop(view));
  await view.findByRole("dialog", { name: "You still have control" });
  fireEvent.click(view.getByRole("button", { name: "Hand back" }));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "The Bot's screen" })).toBeNull(),
  );
  expect(released).toHaveLength(1);
  expect(released[0]).toStartWith("POST ");
});

test("Stay keeps the person in the Bot's screen with the wheel", async () => {
  serve("human");
  const view = await openFullSize();
  await view.findAllByText(/You have control/);

  fireEvent.click(closeButton(view));
  await view.findByRole("dialog", { name: "You still have control" });
  fireEvent.click(view.getByRole("button", { name: "Stay" }));

  await waitFor(() =>
    expect(
      view.queryByRole("dialog", { name: "You still have control" }),
    ).toBeNull(),
  );
  expect(view.getByRole("dialog", { name: "The Bot's screen" })).toBeDefined();
  expect(released).toEqual([]);
});

/** The layer over the Bot's browser that catches a press while the Bot drives it. */
function botsBrowser() {
  const layer = document.querySelector('[data-slot="offer-control"]');
  if (!layer)
    throw new Error("Nothing over the Bot's browser to catch a press");
  return layer;
}

test("watching a Bot work, a press on its browser asks to take control, and Not now leaves it with the Bot", async () => {
  serve("bot");
  const view = await openFullSize();
  await waitFor(() => botsBrowser());

  fireEvent.pointerDown(botsBrowser());

  await view.findByRole("dialog", { name: "Take control?" });
  fireEvent.click(view.getByRole("button", { name: "Not now" }));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "Take control?" })).toBeNull(),
  );
  // Still open on the Bot's screen, still the Bot's to drive.
  expect(view.getByRole("dialog", { name: "The Bot's screen" })).toBeDefined();
  expect(taken).toEqual([]);
});

test("watching a Bot work, the wheel turned over its browser asks too, and Take control takes it", async () => {
  serve("bot");
  const view = await openFullSize();
  await waitFor(() => botsBrowser());

  fireEvent.wheel(botsBrowser());
  await view.findByRole("dialog", { name: "Take control?" });
  fireEvent.click(view.getByRole("button", { name: "Take control" }));

  await waitFor(() =>
    expect(view.queryByRole("dialog", { name: "Take control?" })).toBeNull(),
  );
  expect(taken).toHaveLength(1);
  expect(taken[0]).toStartWith("POST ");
  // With the wheel theirs, the browser takes their presses and nothing is over it.
  await view.findAllByText(/You have control/);
  expect(document.querySelector('[data-slot="offer-control"]')).toBeNull();
});
