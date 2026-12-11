import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  asleepOrStarting,
  WindowsComputerAsleep,
} from "@/components/windows-computer/windows-computer-asleep";
import type { Problem } from "@/lib/api/generated/model";
import { getGetWindowsComputerResponseMock } from "@/lib/api/generated/windows-computer/windows-computer.msw";
import type { WindowsComputer } from "@/lib/windows-computer/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/** A sleeping Windows computer offers Wake it; one waking up says it is starting. */

const wakes: (string | null)[] = [];
const server = setupServer(
  http.post(
    "*/api/v2/organizations/:organizationId/windows-computer/wake",
    ({ request }) => {
      wakes.push(request.headers.get("idempotency-key"));
      return HttpResponse.json(computer("starting"), { status: 202 });
    },
  ),
  http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
    HttpResponse.json(computer("starting")),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  queryClient.clear();
  wakes.length = 0;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The OpenBot-managed computer the server answers: asleep (with why its last wake failed, if it did) or waking. */
function computer(
  reason: "sleeping" | "starting",
  error: string | null = null,
): WindowsComputer {
  return {
    ...getGetWindowsComputerResponseMock(),
    available: false,
    connected: false,
    enrolled: true,
    unavailableReason: reason,
    control: null,
    machine: {
      provider: "azure",
      state: reason === "sleeping" ? "sleeping" : "waking",
      error,
    },
  };
}

const WAKE_FAILED =
  "OpenBot couldn't start your Windows computer. Wake it again.";

function draw(value: WindowsComputer) {
  return render(
    <QueryClientProvider client={queryClient}>
      <WindowsComputerAsleep computer={value} />
    </QueryClientProvider>,
  );
}

test("a sleeping computer offers Wake it", async () => {
  const view = draw(computer("sleeping"));
  expect(
    view.getByText(
      "Your Windows computer is asleep. It wakes when a Bot needs it, or now:",
    ),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await waitFor(() => expect(wakes).toHaveLength(1));
  await settleReactWork();
  expect(wakes).toHaveLength(1);
  expect(wakes[0]).toBeTruthy();
});

test("a waking computer shows Starting your Windows computer, and doesn't call it a first start", () => {
  const view = draw(computer("starting"));
  const status = view.container.querySelector(
    "[data-slot=computer-starting] [role=status]",
  );
  expect(status?.textContent).toContain("Starting your Windows computer");
  expect(status?.textContent).toContain("Waking it takes a minute or two.");
  expect(status?.textContent).not.toContain("first start");
});

test("a computer still being created says it is being created, not waking", () => {
  const view = draw({
    ...computer("starting"),
    machine: { provider: "azure", state: "creating", error: null },
  });
  const status = view.container.querySelector(
    "[data-slot=computer-starting] [role=status]",
  );
  expect(status?.textContent).toContain(
    "OpenBot is creating your Windows computer. This takes a few minutes.",
  );
  expect(status?.textContent).not.toContain("Waking");
});

test("a sleeping computer whose last wake failed says so next to Wake it", () => {
  const view = draw(computer("sleeping", WAKE_FAILED));
  expect(view.getByRole("alert").textContent).toBe(WAKE_FAILED);
  expect(view.getByRole("button", { name: "Wake it" })).toBeTruthy();
});

test("a sleeping computer with no failed wake shows no alert", () => {
  const view = draw(computer("sleeping"));
  expect(view.queryByRole("alert")).toBeNull();
});

test("only the sleeping and starting reasons are asleep or starting", () => {
  expect(asleepOrStarting(computer("sleeping"))).toBe(true);
  expect(asleepOrStarting(computer("starting"))).toBe(true);
  expect(
    asleepOrStarting({ ...computer("sleeping"), unavailableReason: "locked" }),
  ).toBe(false);
});

const WAKE_PATH =
  "*/api/v2/organizations/:organizationId/windows-computer/wake";

/** The server's refusal of a wake, as it answers one: a 503 Problem. */
const CANT_WAKE: Problem = {
  type: "https://open.bot/errors/windows-computer-creation-unavailable",
  title: "Windows computer creation is unavailable.",
  status: 503,
  detail: "OpenBot can't start Windows computers now.",
  code: "WINDOWS_COMPUTER_CREATION_UNAVAILABLE",
  category: "dependency",
  retryable: false,
  requestId: "req_test",
  traceId: "trace_test",
};

function refuseWakes() {
  server.use(
    http.post(WAKE_PATH, () =>
      HttpResponse.json(CANT_WAKE, {
        status: 503,
        headers: { "content-type": "application/problem+json" },
      }),
    ),
  );
}

/** Wakes that stay on their way until the returned function lets them answer. */
function holdWakes(): () => void {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post(WAKE_PATH, async () => {
      await released;
      return HttpResponse.json(computer("starting"), { status: 202 });
    }),
  );
  return release;
}

function redraw(view: ReturnType<typeof draw>, value: WindowsComputer) {
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <WindowsComputerAsleep computer={value} />
    </QueryClientProvider>,
  );
}

test("a failed wake is said in an alert", async () => {
  refuseWakes();
  const view = draw(computer("sleeping"));
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain(CANT_WAKE.detail);
});

test("after a failed wake request, a later wake that fails says the newer failure", async () => {
  refuseWakes();
  const view = draw(computer("sleeping"));
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    CANT_WAKE.detail,
  );

  // A Bot wakes it, and the cloud fails to start it.
  redraw(view, computer("starting"));
  expect(view.queryByRole("alert")).toBeNull();
  redraw(view, computer("sleeping", WAKE_FAILED));
  expect(view.getByRole("alert").textContent).toBe(WAKE_FAILED);
});

test("after a failed wake request, a later sleep with no failure shows no alert", async () => {
  refuseWakes();
  const view = draw(computer("sleeping"));
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await view.findByRole("alert");

  redraw(view, computer("starting"));
  redraw(view, computer("sleeping"));
  expect(view.queryByRole("alert")).toBeNull();
});

test("a failed wake request gives way to a machine failure that comes while it stays asleep", async () => {
  refuseWakes();
  const view = draw(computer("sleeping"));
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await view.findByRole("alert");

  redraw(view, computer("sleeping", WAKE_FAILED));
  expect(view.getByRole("alert").textContent).toBe(WAKE_FAILED);
});

test("while a wake is on its way, no failure is shown and Wake it can't be pressed again", async () => {
  const release = holdWakes();
  const view = draw(computer("sleeping", WAKE_FAILED));
  expect(view.getByRole("alert")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await waitFor(() =>
    expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(true),
  );
  expect(view.queryByRole("alert")).toBeNull();
  release();
  await settleReactWork();
});

test("pressing Wake it again after a failed request hides that failure while it is on its way", async () => {
  refuseWakes();
  const view = draw(computer("sleeping"));
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await view.findByRole("alert");

  const release = holdWakes();
  fireEvent.click(view.getByRole("button", { name: "Wake it" }));
  await waitFor(() =>
    expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(true),
  );
  expect(view.queryByRole("alert")).toBeNull();
  release();
  await settleReactWork();
});
