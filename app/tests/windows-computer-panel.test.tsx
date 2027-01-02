import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { getGetWindowsComputerResponseMock } from "@/lib/api/generated/windows-computer/windows-computer.msw";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";

/**
 * A conversation's computer panel for a Bot set to work on a Windows computer (Bot.computer): the person's own, for
 * any Bot of theirs, not one Bot a Windows computer was set up for. Not connected yet, it says so and where to connect.
 */

/** Windows computers are on; whether this person has connected one is `enrolled`. */
let enrolled = true;
/** Why the computer can't be used right now, when it can't. */
let unavailableReason: "sleeping" | "starting" | undefined;
/** Why the asleep computer's last wake failed, when it did. */
let wakeError: string | null = null;
/** Screen sockets opened. */
let socketsOpened = 0;
/** The deployment's `windowsComputers`; left out, the deployment isn't answered, as before. */
let windowsComputers: boolean | undefined;
/** Reads of the person's Windows computer. */
let windowsReads = 0;

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/bots/:botId", ({ params }) =>
    HttpResponse.json({
      bot: {
        ...getGetBotResponseMock().bot,
        id: String(params.botId),
        computer: "windows",
      },
    }),
  ),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    windowsComputers === undefined
      ? new HttpResponse(null, { status: 404 })
      : HttpResponse.json({ edition: "team", windowsComputers }),
  ),
  http.get("*/api/v2/organizations/:organizationId/windows-computer", () => {
    windowsReads += 1;
    return HttpResponse.json({
      ...getGetWindowsComputerResponseMock(),
      available: true,
      connected: enrolled,
      enrolled,
      ...(unavailableReason
        ? {
            unavailableReason,
            available: false,
            connected: false,
            machine: {
              provider: "azure",
              state: unavailableReason === "sleeping" ? "sleeping" : "waking",
              error: wakeError,
            },
          }
        : {}),
      control: { holder: "bot", since: "2026-11-27T09:00:00.000Z" },
    });
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

let realWebSocket: typeof WebSocket;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  realWebSocket = globalThis.WebSocket;
  // The live screen's socket: opened and never answered, which is all these tests need of it.
  globalThis.WebSocket = class {
    readyState = 0;
    constructor() {
      socketsOpened += 1;
    }
    onopen = null;
    onclose = null;
    onerror = null;
    onmessage = null;
    send() {}
    close() {}
  } as unknown as typeof WebSocket;
});
afterEach(() => {
  cleanup();
  enrolled = true;
  unavailableReason = undefined;
  wakeError = null;
  socketsOpened = 0;
  windowsComputers = undefined;
  windowsReads = 0;
});
afterAll(() => {
  globalThis.WebSocket = realWebSocket;
  server.close();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function drawPanel(agentId: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({
    component: () => <ComputerViewPanel agentId={agentId} />,
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/windows-computer",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("any Bot set to work on a Windows computer shows the person's own", async () => {
  for (const botId of ["general-assistant", "research-bot"]) {
    const view = drawPanel(botId);
    expect(
      await view.findByRole("button", {
        name: "Open your Windows computer's screen full size",
      }),
    ).toBeTruthy();
    expect(view.queryByText("No Windows computer yet")).toBeNull();
    cleanup();
  }
});

test("a person who has not connected a Windows computer is told so and where to connect one", async () => {
  enrolled = false;
  const view = drawPanel("general-assistant");
  expect(await view.findByText("No Windows computer yet")).toBeTruthy();
  const link = view.getByRole("link", {
    name: "Connect your Windows computer",
  });
  expect(link.getAttribute("href")).toBe("/windows-computer");
  expect(
    view.queryByRole("button", {
      name: "Open your Windows computer's screen full size",
    }),
  ).toBeNull();
});

test("a sleeping Windows computer shows Wake in place of the screen, and opens no socket", async () => {
  unavailableReason = "sleeping";
  const view = drawPanel("general-assistant");
  expect(await view.findByRole("button", { name: "Wake it" })).toBeTruthy();
  expect(
    view.queryByRole("button", {
      name: "Open your Windows computer's screen full size",
    }),
  ).toBeNull();
  expect(socketsOpened).toBe(0);
});

test("a sleeping Windows computer whose wake failed says why next to Wake", async () => {
  unavailableReason = "sleeping";
  wakeError = "OpenBot couldn't start your Windows computer. Wake it again.";
  const view = drawPanel("general-assistant");
  expect(await view.findByRole("button", { name: "Wake it" })).toBeTruthy();
  expect(view.getByRole("alert").textContent).toBe(wakeError);
});

test("where the deployment says there are no Windows computers, the panel says so and never asks for one", async () => {
  windowsComputers = false;
  const view = drawPanel("general-assistant");
  expect(
    await view.findByRole("region", { name: "Windows computer sidebar" }),
  ).toBeTruthy();
  expect(view.getByText("No Windows computers")).toBeTruthy();
  expect(windowsReads).toBe(0);
  expect(socketsOpened).toBe(0);
});

test("where the deployment says there are Windows computers, the panel reads the person's", async () => {
  windowsComputers = true;
  const view = drawPanel("general-assistant");
  expect(
    await view.findByRole("button", {
      name: "Open your Windows computer's screen full size",
    }),
  ).toBeTruthy();
  expect(windowsReads).toBeGreaterThan(0);
});

test("a starting Windows computer says so in place of the screen, and opens no socket", async () => {
  unavailableReason = "starting";
  const view = drawPanel("general-assistant");
  expect(
    await view.findByRole("progressbar", {
      name: "Starting your Windows computer",
    }),
  ).toBeTruthy();
  expect(
    view.queryByRole("button", {
      name: "Open your Windows computer's screen full size",
    }),
  ).toBeNull();
  expect(socketsOpened).toBe(0);
});
