import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { ToolLine } from "@/components/channels/tool-line";
import { ComputerView } from "@/components/computer/computer-view";
import type { Problem } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";

test("a call turned away by a computer still starting reads as not done yet, not as a failure", () => {
  const view = render(
    <ToolLine
      label="Clicked"
      detail="The computer is still starting."
      notYet
    />,
  );
  const line = view.getByText("Clicked, not done yet");
  expect(line.closest(".text-warning")).toBeNull();
  expect(line.closest(".text-destructive")).toBeNull();
  expect(view.queryByText(/didn't work/)).toBeNull();
});

/**
 * A computer starting in front of a person never reads as a failure.
 *
 * The panel used to call the first frameless screenshot a problem, so every cold start opened on
 * "Can't show the screen right now… ask an admin", and every blip in the live stream covered the
 * screen with a Retry panel. What a person should see instead is a sentence saying the computer is
 * starting, a small "Reconnecting…" while the stream comes back, and a problem only when there
 * really is one.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: SocketDouble[] = [];

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
    SocketDouble.all.push(this);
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
// Prototypes outlive this file: bun runs every test file in one process, and a canvas stub left
// behind here breaks the next file that draws on one.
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
  // Without an observer the preview counts as on screen, which is what these cases are about.
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

afterEach(() => {
  cleanup();
  SocketDouble.all = [];
  globalThis.fetch = originalFetch;
});

afterAll(() => {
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

const control = {
  holder: "bot",
  since: new Date(0).toISOString(),
  requested: false,
};

/** A server whose answers are given per path ending; anything else is a 404. */
function serve(routes: Record<string, () => Response>) {
  globalThis.fetch = (async (input) => {
    const path = String(input);
    for (const [ending, answer] of Object.entries(routes)) {
      if (path.endsWith(ending)) return answer();
    }
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const frame = () =>
  Response.json({
    base64: "AAAA",
    width: 320,
    height: 200,
    capturedAt: new Date(0).toISOString(),
    url: "https://example.com",
  });

test("a computer that is starting says so, calmly, and shows no problem", async () => {
  serve({
    "/status": () => Response.json({ botId: "sales", state: "starting" }),
    "/screenshot": () => Response.json({ ready: false, state: "starting" }),
  });

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      toolCallId="call-1"
    />,
  );

  expect(await view.findByText("Starting Sales's computer")).toBeDefined();
  expect(view.getByText("The first start takes about a minute.")).toBeDefined();
  expect(view.queryByText(/can't show the screen/i)).toBeNull();
  expect(view.queryByText(/error/i)).toBeNull();
});

test("failed screenshots during a start are not a problem until the grace runs out", async () => {
  serve({
    "/status": () => Response.json({ botId: "sales", state: "starting" }),
    "/screenshot": () =>
      Response.json(
        { error: "The computer did not respond." },
        { status: 503 },
      ),
  });

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      startupGraceMs={200}
    />,
  );

  await view.findByText(/^Starting Sales's computer/);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(view.queryByText(/can't show the screen/i)).toBeNull();

  // Past the grace, with still no frame, it is worth saying.
  expect(
    await view.findByText(
      "Can't show the screen right now",
      {},
      { timeout: 1000 },
    ),
  ).toBeDefined();
  expect(view.getByText("The computer did not respond.")).toBeDefined();
});

test("Try again on a start that ran past the wait asks for the computer again and waits afresh", async () => {
  let asked = 0;
  let failing = true;
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith("/wake") && init?.method === "POST") {
      asked += 1;
      failing = false;
      return Response.json({ botId: "sales", state: "starting" });
    }
    if (path.endsWith("/status"))
      return Response.json({ botId: "sales", state: "starting" });
    if (path.endsWith("/screenshot"))
      return failing
        ? Response.json(
            { error: "The computer did not respond." },
            { status: 503 },
          )
        : Response.json({ ready: false, state: "starting" });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      startupGraceMs={150}
    />,
  );

  const again = await view.findByRole(
    "button",
    { name: "Try again" },
    { timeout: 1000 },
  );
  expect(view.getByText("Can't show the screen right now")).toBeDefined();
  fireEvent.click(again);

  // Asked for once more, and back to starting: the wait begins again rather than the problem staying.
  expect(await view.findByText("Starting Sales's computer")).toBeDefined();
  expect(asked).toBe(1);
  expect(view.queryByText("Can't show the screen right now")).toBeNull();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
  expect(view.queryByText("Can't show the screen right now")).toBeNull();
});

test("a computer the server cannot reach is a problem straight away", async () => {
  serve({
    "/status": () =>
      Response.json({
        botId: "sales",
        state: "unreachable",
        reason: "supervisor down",
      }),
    "/screenshot": () =>
      Response.json({
        ready: false,
        state: "unreachable",
        reason: "supervisor down",
      }),
  });

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );

  expect(await view.findByText("Can't reach Sales's computer")).toBeDefined();
  expect(view.getByText("It isn't answering right now.")).toBeDefined();
  // With a way forward, and no wheel on a computer with no screen to drive.
  expect(view.getByRole("button", { name: "Try again" })).toBeDefined();
  expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
  // The provider's own words are for an admin, not this screen.
  expect(view.queryByText(/supervisor down/)).toBeNull();
});

test("a computer that is off, watched from the side panel, says it starts when the Bot uses it", async () => {
  serve({
    "/status": () => Response.json({ botId: "sales", state: "absent" }),
    "/screenshot": () => Response.json({ ready: false, state: "absent" }),
  });

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      startupGraceMs={30}
    />,
  );

  expect(
    await view.findByText(
      "Sales's computer is off. It starts when the Bot next uses it.",
    ),
  ).toBeDefined();
  // Off is not stalled: waiting past the grace still shows no problem.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  expect(view.queryByText(/can't show the screen/i)).toBeNull();
});

/** A server that keeps a computer off until it is asked to start it, and counts the asking. */
function serveComputerThatStartsWhenAsked() {
  const asked = { times: 0 };
  const state = () => (asked.times > 0 ? "starting" : "absent");
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith("/wake") && init?.method === "POST") {
      asked.times += 1;
      return Response.json({ botId: "sales", state: "starting" });
    }
    if (path.endsWith("/status"))
      return Response.json({ botId: "sales", state: state() });
    if (path.endsWith("/screenshot"))
      return Response.json({ ready: false, state: state() });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return asked;
}

test("opening the screen beside a conversation leaves a computer that is off as it is, and Turn on starts it, once", async () => {
  const asked = serveComputerThatStartsWhenAsked();

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );

  // Opened, and many polls later: off, with the press that starts it, and nothing asked of the server.
  const turnOn = await view.findByRole("button", { name: "Turn on" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  expect(asked.times).toBe(0);
  expect(view.getByRole("status").textContent).toBe(
    "Sales's computer is off. It starts when the Bot next uses it.",
  );
  expect(view.queryByText(/^Starting/)).toBeNull();

  fireEvent.click(turnOn);
  expect(await view.findByText("Starting Sales's computer")).toBeDefined();
  expect(view.getByText("The first start takes about a minute.")).toBeDefined();
  // Many more polls: it was asked for once, and is never called off while it comes up.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  expect(asked.times).toBe(1);
  expect(view.queryByText(/is off/)).toBeNull();
  expect(view.queryByRole("button", { name: "Turn on" })).toBeNull();
});

test("a card in a turn does not start a computer that is off: the Bot's action does", async () => {
  const asked = serveComputerThatStartsWhenAsked();

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      toolCallId="call-1"
    />,
  );

  await view.findByText(/^Starting Sales's computer/);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  expect(asked.times).toBe(0);
});

test("a server with no way to start a computer leaves the screen as it was after Turn on: off, never starting, and says it couldn't", async () => {
  let asked = 0;
  const errors: unknown[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => void errors.push(args);
  console.warn = (...args: unknown[]) => void errors.push(args);
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.endsWith("/wake")) {
      asked += 1;
      // Slow enough that whatever the screen says while it waits is seen.
      await new Promise((resolve) => setTimeout(resolve, 150));
      return Response.json({ error: "Not found." }, { status: 404 });
    }
    if (path.endsWith("/status"))
      return Response.json({ botId: "sales", state: "absent" });
    if (path.endsWith("/screenshot"))
      return Response.json({ ready: false, state: "absent" });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const view = renderWithQueries(
      <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
    );
    const off = "Sales's computer is off. It starts when the Bot next uses it.";
    await view.findByText(off);
    fireEvent.click(view.getByRole("button", { name: "Turn on" }));
    // While the call is out, once it is refused, and for many polls after: off, and nothing else.
    for (let pass = 0; pass < 30; pass++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(view.getByText(off)).toBeDefined();
      expect(view.queryByText(/^Starting/)).toBeNull();
      expect(view.queryByText(/can't show the screen/i)).toBeNull();
    }
    // The press is answered: it couldn't, and the button is there to press again.
    expect(view.getByRole("alert").textContent).toBe(
      "Couldn't turn it on. Try again.",
    );
    expect(view.getByRole("button", { name: "Turn on" })).toBeDefined();
    expect(asked).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
});

test("a computer the organization has no room for says why it stays off, calmly, instead of that it starts when the Bot uses it", async () => {
  const atLimit =
    "This organization already has 1 computer, the most OpenBot allows it. Ask an admin to make room.";
  let asked = 0;
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith("/wake") && init?.method === "POST") {
      asked += 1;
      const refusal: Problem = {
        type: "https://open.bot/errors/test",
        title: atLimit,
        status: 429,
        detail: atLimit,
        code: "COMPUTER_LIMIT_REACHED",
        category: "rate_limit",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      };
      return new Response(JSON.stringify(refusal), {
        status: 429,
        headers: { "content-type": "application/problem+json" },
      });
    }
    if (path.endsWith("/status"))
      return Response.json({ botId: "sales", state: "absent" });
    if (path.endsWith("/screenshot"))
      return Response.json({ ready: false, state: "absent" });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );

  fireEvent.click(await view.findByRole("button", { name: "Turn on" }));
  const sentence = await view.findByText(atLimit);
  const blocked = sentence.closest("[data-slot=computer-blocked]");
  expect(blocked?.textContent).toContain("Can't start Sales's computer");
  // It won't start when the Bot next uses it either, so that is not said; nor is it a problem in red.
  expect(view.queryByText(/is off/)).toBeNull();
  expect(view.queryByText(/can't show the screen/i)).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  // Many polls later it is still said, and the start was asked for once.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  expect(view.getByText(atLimit)).toBeDefined();
  expect(asked).toBe(1);
  // A computer that can't start has no screen to take: no Take control on it, here or full size, and nothing to
  // record (the end-to-end run offered both).
  expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
  fireEvent.click(
    view.getByRole("button", { name: "Open the Bot's screen full size" }),
  );
  const full = await view.findByRole("dialog");
  expect(within(full).getAllByText(atLimit).length).toBeGreaterThan(0);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  expect(within(full).queryByRole("button", { name: "Take control" })).toBe(
    null,
  );
  expect(within(full).queryByRole("button", { name: /Record/ })).toBeNull();
  expect(within(full).queryByText(/Record a task/)).toBeNull();
  expect(within(full).queryByText(/Couldn't load the Bot's browser/)).toBe(
    null,
  );
});

test("beside a conversation, a computer at the limit shows the whole sentence and, to an admin, a link to Computers that opens it, with no control bar over them", async () => {
  // The end-to-end run: "General Assistant has control · Take control" sat over the blocked state, cutting its
  // sentence and covering the admin's Open Computers, which could not be clicked.
  const atLimit =
    "This organization already has 1 computer, the most OpenBot allows it. Ask an admin to make room.";
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (path.endsWith("/wake") && init?.method === "POST") {
      const refusal: Problem = {
        type: "https://open.bot/errors/test",
        title: atLimit,
        status: 429,
        detail: atLimit,
        code: "COMPUTER_LIMIT_REACHED",
        category: "rate_limit",
        retryable: false,
        requestId: "req_test",
        traceId: "trace_test",
      };
      return new Response(JSON.stringify(refusal), {
        status: 429,
        headers: { "content-type": "application/problem+json" },
      });
    }
    if (path.endsWith("/status"))
      return Response.json({ botId: "sales", state: "absent" });
    if (path.endsWith("/screenshot"))
      return Response.json({ ready: false, state: "absent" });
    if (path.endsWith("/control")) return Response.json(control);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "dana",
    email: "dana@example.com",
    role: "admin",
    onboarding: null,
  });
  const root = createRootRoute({ component: Outlet });
  const conversation = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <ComputerView active computerId="sales" intervalMs={10} name="Sales" />
    ),
  });
  const computers = createRoute({
    getParentRoute: () => root,
    path: "/admin/computers",
    component: () => <p>Computers page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([conversation, computers]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  fireEvent.click(await view.findByRole("button", { name: "Turn on" }));
  const link = await view.findByRole("link", { name: "Open Computers" });
  // The whole sentence, and no bar over it offering to take a computer that can't start.
  expect(view.getByText(atLimit)).toBeDefined();
  expect(view.getByText("Can't start Sales's computer")).toBeDefined();
  expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
  expect(view.queryByText(/has control/)).toBeNull();
  // A link of its own, not inside the tile's button, and it goes there.
  expect(link.closest("button")).toBeNull();
  fireEvent.click(link);
  expect(await view.findByText("Computers page")).toBeDefined();
});

test("a live stream that drops shows a quiet badge, not the Retry panel", async () => {
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
    clearRect: () => undefined,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  serve({ "/screenshot": frame });

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );
  await view.findByAltText("What the Bot is looking at");
  fireEvent.click(view.getByLabelText("Open the Bot's screen full size"));
  await waitFor(() => expect(SocketDouble.all.length).toBe(1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await act(async () => {
    SocketDouble.all[0]?.onclose?.();
  });

  expect(view.getByText("Reconnecting…")).toBeDefined();
  expect(view.queryByText("Retry")).toBeNull();
});

test("a computer that was off and then fails is not called off for ever", async () => {
  // The first answer says off; every one after it is a failed screenshot of a computer now up.
  let shots = 0;
  serve({
    "/status": () => Response.json({ botId: "sales", state: "ready" }),
    "/screenshot": () =>
      shots++ === 0
        ? Response.json({ ready: false, state: "absent" })
        : Response.json(
            { error: "The computer did not respond." },
            { status: 503 },
          ),
  });

  const view = renderWithQueries(
    <ComputerView
      active
      computerId="sales"
      intervalMs={10}
      name="Sales"
      startupGraceMs={100}
    />,
  );

  expect(
    await view.findByText(
      "Can't show the screen right now",
      {},
      { timeout: 1000 },
    ),
  ).toBeDefined();
  expect(view.queryByText(/is off/)).toBeNull();
});

test("a computer that goes to sleep stops showing its last frame, and is not started again", async () => {
  let shots = 0;
  let asked = 0;
  serve({
    "/wake": () => {
      asked += 1;
      return Response.json({ botId: "sales", state: "starting" });
    },
    // Up while its first frame is taken, as a computer that can be photographed is.
    "/status": () =>
      Response.json({ botId: "sales", state: shots < 2 ? "ready" : "absent" }),
    "/screenshot": () =>
      shots++ === 0
        ? frame()
        : Response.json({ ready: false, state: "absent" }),
  });

  const view = renderWithQueries(
    <ComputerView active computerId="sales" intervalMs={10} name="Sales" />,
  );

  await view.findByAltText("What the Bot is looking at");
  await waitFor(() => {
    expect(
      view.getByText(
        "Sales's computer is off. It starts when the Bot next uses it.",
      ),
    ).toBeDefined();
    expect(view.queryByAltText("What the Bot is looking at")).toBeNull();
  });
  // Nobody opened anything: the screen was already open when the computer went off.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
  expect(asked).toBe(0);
});
