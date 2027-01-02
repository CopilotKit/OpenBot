import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  controlWords,
  NOT_MASKED,
  programsFrom,
  unavailableWords,
  WindowsComputerPage,
  WindowsComputerView,
} from "@/components/windows-computer/windows-computer-page";
import {
  getGetWindowsComputerResponseMock,
  getReleaseWindowsComputerControlMockHandler,
  getTakeWindowsComputerControlMockHandler,
  getWindowsComputerMock,
} from "@/lib/api/generated/windows-computer/windows-computer.msw";
import {
  type WindowsComputer,
  windowsComputerQueryOptions,
} from "@/lib/windows-computer/queries";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * The Windows computer's page: its live screen, labelled as not masked and driven only while the person holds control,
 * and taking it over and handing it back through the client generated from api/openapi.yaml.
 */

/** Every socket the page opened, and what it sent on each. */
const sockets: { url: string; sent: string[]; socket: FakeSocket }[] = [];

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(url: string) {
    sockets.push({ url, sent: [], socket: this });
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    });
  }
  send(data: string) {
    sockets.find((entry) => entry.socket === this)?.sent.push(data);
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
}

const requests: string[] = [];
const server = setupServer(
  // Connected, whatever the generated mock draws: the connect panel has tests of its own below.
  http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
    HttpResponse.json({
      ...getGetWindowsComputerResponseMock(),
      connected: true,
      enrolled: true,
    }),
  ),
  ...getWindowsComputerMock(),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}`);
});

let realWebSocket: typeof WebSocket;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  // After MSW's listen, which puts its own WebSocket interceptor in the global's place.
  realWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  queryClient.clear();
  requests.length = 0;
  sockets.length = 0;
});
afterAll(async () => {
  globalThis.WebSocket = realWebSocket;
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <WindowsComputerPage />
    </QueryClientProvider>,
  );
}

/** The Windows computer, with control held by `holder`. */
function heldBy(holder: "bot" | "human") {
  return http.get(
    "*/api/v2/organizations/:organizationId/windows-computer",
    () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: true,
        connected: true,
        enrolled: true,
        unavailableReason: undefined,
        control: {
          holder,
          since: "2026-11-20T09:13:41.000Z",
          ...(holder === "human" ? { reason: "taken" } : {}),
          snapshotRequired: holder === "human",
        },
      }),
  );
}

/** The page, its one screen socket, and a picture on its canvas to click and type on. */
async function liveScreen() {
  const view = draw();
  expect(await view.findByText(NOT_MASKED)).toBeTruthy();
  await waitFor(() => expect(sockets).toHaveLength(1));
  const entry = sockets[0];
  if (!entry) throw new Error("no socket");
  entry.socket.onmessage?.({
    data: JSON.stringify({
      type: "frame",
      data: "AAAA",
      width: 800,
      height: 600,
    }),
  });
  const canvas = view.container.querySelector("canvas") as HTMLCanvasElement;
  canvas.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  await settleReactWork();
  return { view, entry, canvas };
}

test("the screen is watched at the Windows computer's address and said to be unmasked; while the Bot has it, nothing is sent", async () => {
  server.use(heldBy("bot"));
  const { entry, canvas } = await liveScreen();
  expect(requests).toContain(
    "GET /api/v2/organizations/default/windows-computer",
  );
  expect(new URL(entry.url).pathname).toBe(
    "/api/v2/organizations/default/windows-computer/screen",
  );
  fireEvent.mouseDown(canvas, { clientX: 10, clientY: 10, button: 0 });
  fireEvent.mouseUp(canvas, { clientX: 10, clientY: 10, button: 0 });
  fireEvent.keyDown(canvas, { key: "a", code: "KeyA" });
  fireEvent.wheel(canvas, { deltaY: 100 });
  await settleReactWork();
  expect(
    entry.sent.filter((message) => !message.includes("frame-received")),
  ).toEqual([]);
});

test("once the person holds control, what they click on the screen goes to the Windows computer", async () => {
  server.use(heldBy("human"));
  const { entry, canvas } = await liveScreen();
  fireEvent.mouseDown(canvas, {
    clientX: 40,
    clientY: 30,
    button: 0,
    detail: 1,
  });
  fireEvent.mouseUp(canvas, { clientX: 40, clientY: 30, button: 0, detail: 1 });
  await waitFor(() =>
    expect(
      entry.sent
        .map((message) => JSON.parse(message) as Record<string, unknown>)
        .filter(
          (message) => message.type === "mouse" && message.event === "pressed",
        ),
    ).toHaveLength(1),
  );
  const pressed = entry.sent
    .map((message) => JSON.parse(message) as Record<string, unknown>)
    .find((message) => message.type === "mouse" && message.event === "pressed");
  expect(pressed).toMatchObject({ x: 40, y: 30, button: "left" });
});

test("taking it over and handing it back are writes at the API's address, each with its own Idempotency-Key", async () => {
  const keys: string[] = [];
  server.use(
    getTakeWindowsComputerControlMockHandler(({ request }) => {
      keys.push(request.headers.get("idempotency-key") ?? "");
      return {
        holder: "human",
        since: "2026-11-20T09:13:41.000Z",
        snapshotRequired: true,
      };
    }),
    getReleaseWindowsComputerControlMockHandler(({ request }) => {
      keys.push(request.headers.get("idempotency-key") ?? "");
      return {
        holder: "bot",
        since: "2026-11-20T09:20:05.000Z",
        snapshotRequired: true,
      };
    }),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Take over" }));
  await settleReactWork();
  expect(requests).toContain(
    "POST /api/v2/organizations/default/windows-computer/control/take",
  );

  // The next read says the person has it now.
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: true,
        connected: true,
        enrolled: true,
        control: {
          holder: "human",
          since: "2026-11-20T09:13:41.000Z",
          reason: "taken",
          snapshotRequired: true,
        },
      }),
    ),
  );
  await queryClient.invalidateQueries();
  fireEvent.click(await view.findByRole("button", { name: "Hand back" }));
  await settleReactWork();
  expect(requests).toContain(
    "POST /api/v2/organizations/default/windows-computer/control/release",
  );
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe("");
  expect(keys[0]).not.toBe(keys[1]);
});

test("with no Windows computer for the person, the page says there is none", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(
        {
          type: "https://open.bot/errors/not-found",
          title: "Not found.",
          status: 404,
        },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    ),
  );
  const view = draw();
  expect(
    await view.findByText("There's no Windows computer set up for you."),
  ).toBeTruthy();
  expect(sockets).toEqual([]);
});

test("where the deployment says there are no Windows computers, the page says there is none and never asks for one", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/deployment", () =>
      HttpResponse.json({ edition: "team", windowsComputers: false }),
    ),
  );
  const view = draw();
  expect(
    await view.findByText("There's no Windows computer set up for you."),
  ).toBeTruthy();
  await settleReactWork();
  expect(requests).toContain("GET /api/v2/organizations/default/deployment");
  expect(requests).not.toContain(
    "GET /api/v2/organizations/default/windows-computer",
  );
  expect(sockets).toEqual([]);
});

/**
 * How often the read of the Windows computer is asked again after this answer: every Bot's Computer page reads it to
 * know whether to offer the Windows switch. TanStack Query decides at import whether it runs in a browser, before
 * happy-dom is registered here, so the timer itself never runs in this file: the read's own rule is asked instead,
 * of the read as it was answered.
 */
async function askedAgainAfter(): Promise<number | false | undefined> {
  const options = windowsComputerQueryOptions();
  const observer = new QueryObserver(queryClient, options);
  await observer.refetch();
  const interval = options.refetchInterval;
  return typeof interval === "function"
    ? interval(observer.getCurrentQuery())
    : interval;
}

test("where Windows computers aren't on, nothing asks about one again every few seconds; a computer is read again", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(
        {
          type: "https://open.bot/errors/not-found",
          title: "Not found.",
          status: 404,
        },
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    ),
  );
  expect(await askedAgainAfter()).toBe(false);

  server.resetHandlers();
  queryClient.clear();
  expect(await askedAgainAfter()).toBe(3_000);
});

test("OpenBot holding off says its own sentence, calmly, not a failure in red", async () => {
  const sentence =
    "OpenBot is moving this organization. Try again in a moment.";
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(
        {
          type: "https://open.bot/errors/service-unavailable",
          title: "A service OpenBot depends on is unavailable.",
          status: 503,
          detail: sentence,
        },
        {
          status: 503,
          headers: {
            "content-type": "application/problem+json",
            "retry-after": "60",
          },
        },
      ),
    ),
  );
  const view = draw();
  const said = await view.findByText(sentence);
  expect(said.closest("[data-held]")).toBeTruthy();
  expect(
    view.queryByText(
      "Couldn't load your Windows computer. Try again in a moment.",
    ),
  ).toBeNull();
});

test("the words for who is using it and why it can't be used", () => {
  const mock = getGetWindowsComputerResponseMock();
  expect(
    controlWords({
      ...mock,
      control: { holder: "bot", since: "", snapshotRequired: false },
    }).title,
  ).toBe("Your Bot is using it");
  expect(
    controlWords({
      ...mock,
      control: {
        holder: "human",
        since: "",
        reason: "interference",
        snapshotRequired: true,
      },
    }).description,
  ).toContain("Your Bot stopped when you used the mouse or keyboard");
  // Handed back by the computer itself after the person stopped using it: said so, not left to be guessed.
  const idle = controlWords({
    ...mock,
    control: {
      holder: "bot",
      since: "",
      reason: "idle",
      snapshotRequired: true,
    },
  });
  expect(idle.title).toBe("Your Bot is using it");
  expect(idle.description).toContain("because you hadn't used it for a while");
  expect(
    controlWords({ ...mock, control: null, unavailableReason: "locked" })
      .description,
  ).toBe(unavailableWords("locked"));
  expect(unavailableWords("secure_desktop")).toContain("asking for permission");
  expect(unavailableWords("sleeping")).toBe(
    "Your Windows computer is asleep. It wakes when a Bot needs it.",
  );
  expect(unavailableWords("starting")).toBe("Starting your Windows computer.");
  expect(programsFrom(" notepad.exe, excel.exe  mspaint.exe,,")).toEqual([
    "notepad.exe",
    "excel.exe",
    "mspaint.exe",
  ]);
});

/** A Windows computer that is not connected now, set up before or never. */
function notConnected(enrolled: boolean) {
  return http.get(
    "*/api/v2/organizations/:organizationId/windows-computer",
    () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: false,
        connected: false,
        enrolled,
        unavailableReason: enrolled ? "not_connected" : "not_enrolled",
        control: null,
      }),
  );
}

test("with no Windows computer connected yet, the page makes a code, shows it once, and opens no screen", async () => {
  const keys: string[] = [];
  server.use(
    notConnected(false),
    http.post(
      "*/api/v2/organizations/:organizationId/windows-computer/enrollment-codes",
      ({ request }) => {
        keys.push(request.headers.get("idempotency-key") ?? "");
        return HttpResponse.json(
          {
            code: `obwe_code-${keys.length}`,
            expiresAt: "2026-11-23T10:15:00.000Z",
          },
          { status: 201 },
        );
      },
    ),
  );
  const view = draw();
  expect(await view.findByText("Connect your Windows computer")).toBeTruthy();
  expect(view.queryByText(NOT_MASKED)).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Make a code" }));
  const field = (await view.findByLabelText("Code")) as HTMLInputElement;
  expect(field.value).toBe("obwe_code-1");
  expect(field.readOnly).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Make a new code" }));
  await waitFor(() =>
    expect((view.getByLabelText("Code") as HTMLInputElement).value).toBe(
      "obwe_code-2",
    ),
  );
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
  expect(sockets).toEqual([]);
});

test("a Windows computer set up before and not connected now says it connects by itself", async () => {
  server.use(notConnected(true));
  const view = draw();
  expect(
    await view.findByText("Your Windows computer isn't connected"),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Make a code" })).toBeTruthy();
  expect(unavailableWords("not_connected")).toContain("connects by itself");
});

test("a code that can't be made says so", async () => {
  server.use(
    notConnected(false),
    http.post(
      "*/api/v2/organizations/:organizationId/windows-computer/enrollment-codes",
      () =>
        HttpResponse.json(
          {
            type: "https://open.bot/errors/rate-limited",
            title: "Too many requests.",
            status: 429,
            detail:
              "Too many codes were asked for at once. Wait a few minutes and try again.",
          },
          {
            status: 429,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    ),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: "Make a code" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Too many codes",
  );
});

/** A Windows computer OpenBot manages, not connected now, in `state`. */
function managed(state: string, error: string | null = null) {
  return http.get(
    "*/api/v2/organizations/:organizationId/windows-computer",
    () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: false,
        connected: false,
        enrolled: false,
        unavailableReason: "not_enrolled",
        control: null,
        machine: { provider: "azure", state, error },
      }),
  );
}

test("a Windows computer OpenBot is creating says so and offers no code", async () => {
  server.use(managed("creating"));
  const view = draw();
  expect(
    await view.findByText(
      "OpenBot is creating your Windows computer. This takes a few minutes.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
});

test("a Windows computer OpenBot couldn't create says to ask an admin and offers no code", async () => {
  server.use(managed("failed", "Quota exceeded"));
  const view = draw();
  expect(
    await view.findByText(
      "OpenBot couldn't create your Windows computer. Ask an admin to try again or remove it.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
});

test("a Windows computer OpenBot made says it connects by itself and offers no code", async () => {
  server.use(managed("ready"));
  const view = draw();
  expect(
    await view.findByText(
      "Your Windows computer isn't connected right now. It connects to OpenBot by itself.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
});

test("an unknown state reads as not ready", async () => {
  server.use(managed("hibernating-later"));
  const view = draw();
  expect(
    await view.findByText(
      "Your Windows computer isn't connected right now. It connects to OpenBot by itself.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
});

/** The person's own Windows computer, none yet, where they may (or may not) have OpenBot create one. */
function noneYet(canCreate: boolean | undefined) {
  return http.get(
    "*/api/v2/organizations/:organizationId/windows-computer",
    () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: false,
        connected: false,
        enrolled: false,
        unavailableReason: "not_enrolled",
        control: null,
        machine: null,
        ...(canCreate === undefined ? {} : { canCreate }),
      }),
  );
}

const CREATE = "Create my Windows computer";

test("a person who may create their own Windows computer is offered it beside Make a code", async () => {
  server.use(noneYet(true));
  const view = draw();
  expect(await view.findByRole("button", { name: CREATE })).toBeTruthy();
  expect(view.getByRole("button", { name: "Make a code" })).toBeTruthy();
});

test("nobody else is offered Create: not where the server says no, nor where it doesn't say", async () => {
  for (const canCreate of [false, undefined]) {
    server.use(noneYet(canCreate));
    const view = draw();
    expect(
      await view.findByRole("button", { name: "Make a code" }),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: CREATE })).toBeNull();
    cleanup();
    queryClient.clear();
  }
  // Nor while OpenBot is already creating one.
  server.use(managed("creating"));
  const view = draw();
  await view.findByText(
    "OpenBot is creating your Windows computer. This takes a few minutes.",
  );
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
});

test("Create asks OpenBot once, with an Idempotency-Key, and the page then shows the computer starting", async () => {
  const keys: string[] = [];
  let created = false;
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(
        created
          ? {
              ...getGetWindowsComputerResponseMock(),
              available: false,
              connected: false,
              enrolled: false,
              unavailableReason: "starting",
              control: null,
              canCreate: false,
              machine: { provider: "azure", state: "creating", error: null },
            }
          : {
              ...getGetWindowsComputerResponseMock(),
              available: false,
              connected: false,
              enrolled: false,
              unavailableReason: "not_enrolled",
              control: null,
              machine: null,
              canCreate: true,
            },
      ),
    ),
    http.post(
      "*/api/v2/organizations/:organizationId/windows-computer/machine",
      ({ request }) => {
        keys.push(request.headers.get("idempotency-key") ?? "");
        created = true;
        return HttpResponse.json(
          {
            personId: "dana",
            provider: "azure",
            state: "creating",
            stateSince: "2026-12-13T09:00:00.000Z",
            error: null,
            createdAt: "2026-12-13T09:00:00.000Z",
            createdBy: "dana",
          },
          { status: 202 },
        );
      },
    ),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: CREATE }));
  expect(
    await view.findByRole("progressbar", {
      name: "Starting your Windows computer",
    }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: CREATE })).toBeNull();
  expect(keys).toHaveLength(1);
  expect(keys[0]).toBeTruthy();
});

test("a refused Create says the server's own words", async () => {
  const detail =
    "Your organization has reached its limit of Windows computers. Ask an admin to remove one first.";
  server.use(
    noneYet(true),
    http.post(
      "*/api/v2/organizations/:organizationId/windows-computer/machine",
      () =>
        HttpResponse.json(
          {
            type: "https://open.bot/errors/windows-computer-limit",
            title: "Refused",
            status: 409,
            detail,
            code: "WINDOWS_COMPUTER_LIMIT",
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    ),
  );
  const view = draw();
  fireEvent.click(await view.findByRole("button", { name: CREATE }));
  expect((await view.findByRole("alert")).textContent).toBe(detail);
  expect(view.getByRole("button", { name: CREATE })).toBeTruthy();
});

test("a Windows computer OpenBot couldn't create can be created again by a person who may", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json({
        ...getGetWindowsComputerResponseMock(),
        available: false,
        connected: false,
        enrolled: false,
        unavailableReason: "not_enrolled",
        control: null,
        canCreate: true,
        machine: {
          provider: "azure",
          state: "failed",
          error: "Quota exceeded",
        },
      }),
    ),
  );
  const view = draw();
  expect(await view.findByRole("button", { name: CREATE })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
});

/** The conversation panel's view of the Windows computer (computer-panel.tsx), held by `holder`. */
function drawPanel(holder: "bot" | "human") {
  const computer = {
    ...getGetWindowsComputerResponseMock(),
    available: true,
    connected: true,
    enrolled: true,
    unavailableReason: undefined,
    control: {
      holder,
      since: "2026-11-20T09:13:41.000Z",
      snapshotRequired: holder === "human",
    },
  } as WindowsComputer;
  return render(
    <QueryClientProvider client={queryClient}>
      <WindowsComputerView compact computer={computer} />
    </QueryClientProvider>,
  );
}

/** The screen sockets still open: a closed one is a viewer that let go. */
const openSockets = () =>
  sockets.filter((entry) => entry.socket.readyState !== FakeSocket.CLOSED);

test("in the conversation panel the screen is a tile that opens full size, and only one of the two watches it at a time", async () => {
  const view = drawPanel("bot");
  const tile = await view.findByRole("button", {
    name: "Open your Windows computer's screen full size",
  });
  await waitFor(() => expect(openSockets()).toHaveLength(1));

  fireEvent.click(tile);
  const full = await view.findByRole("dialog", {
    name: "Your Windows computer's screen",
  });
  expect(full).toBeTruthy();
  expect(view.getByText("Showing full size.")).toBeTruthy();
  await waitFor(() => expect(sockets).toHaveLength(2));
  // The tile let go: the Windows computer shows its screen to one viewer, and a newer one replaces the older.
  await waitFor(() => expect(openSockets()).toHaveLength(1));
  expect(full.querySelector("canvas")).toBeTruthy();

  fireEvent.click(
    view.getByRole("button", { name: "Close your Windows computer's screen" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("dialog", { name: "Your Windows computer's screen" }),
    ).toBeNull(),
  );
  expect(
    await view.findByRole("button", {
      name: "Open your Windows computer's screen full size",
    }),
  ).toBeTruthy();
  await waitFor(() => expect(openSockets()).toHaveLength(1));
});

test("a take-over that is refused in the conversation panel says why there, and opens nothing over it", async () => {
  server.use(
    http.post(
      "*/api/v2/organizations/:organizationId/windows-computer/control/take",
      () =>
        HttpResponse.json(
          {
            type: "https://open.bot/errors/conflict",
            title: "The request conflicts with the current state.",
            status: 409,
            detail: "The Windows computer refused. Try again.",
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    ),
  );
  const view = drawPanel("bot");
  fireEvent.click(await view.findByRole("button", { name: "Take over" }));
  expect(
    await view.findByText("The Windows computer refused. Try again."),
  ).toBeTruthy();
  expect(
    view.queryByRole("dialog", { name: "Your Windows computer's screen" }),
  ).toBeNull();
});

test("Take over in the conversation panel takes it and opens the screen full size to work in", async () => {
  const view = drawPanel("bot");
  fireEvent.click(await view.findByRole("button", { name: "Take over" }));
  expect(
    await view.findByRole("dialog", { name: "Your Windows computer's screen" }),
  ).toBeTruthy();
  await waitFor(() =>
    expect(requests).toContain(
      "POST /api/v2/organizations/default/windows-computer/control/take",
    ),
  );
});

/** An OpenBot-managed Windows computer that is asleep or waking, as the server answers it. */
function asleepComputer(
  reason: "sleeping" | "starting",
  error: string | null = null,
) {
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

test("a sleeping Windows computer shows Wake it and opens no screen", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(asleepComputer("sleeping")),
    ),
  );
  const view = draw();
  expect(await view.findByRole("button", { name: "Wake it" })).toBeTruthy();
  expect(view.queryByText(NOT_MASKED)).toBeNull();
  expect(view.queryByRole("button", { name: "Make a code" })).toBeNull();
  expect(sockets).toHaveLength(0);
});

test("a sleeping Windows computer whose wake failed says why next to Wake it", async () => {
  const failed = "OpenBot couldn't start your Windows computer. Wake it again.";
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () =>
      HttpResponse.json(asleepComputer("sleeping", failed)),
    ),
  );
  const view = draw();
  expect(await view.findByRole("button", { name: "Wake it" })).toBeTruthy();
  expect(view.getByRole("alert").textContent).toBe(failed);
});

test("a starting Windows computer says so, asks again every 3 s, and shows the screen once connected", async () => {
  let asked = 0;
  server.use(
    http.get("*/api/v2/organizations/:organizationId/windows-computer", () => {
      asked += 1;
      return HttpResponse.json(
        asked === 1
          ? asleepComputer("starting")
          : {
              ...getGetWindowsComputerResponseMock(),
              available: true,
              connected: true,
              enrolled: true,
              unavailableReason: undefined,
              control: {
                holder: "bot",
                since: "2026-11-20T09:13:41.000Z",
                snapshotRequired: false,
              },
            },
      );
    }),
  );
  const clock = queryClock();
  try {
    const view = draw();
    expect(
      await view.findByRole("progressbar", {
        name: "Starting your Windows computer",
      }),
    ).toBeTruthy();
    expect(view.queryByText(NOT_MASKED)).toBeNull();
    expect(sockets).toHaveLength(0);
    expect(asked).toBe(1);

    await clock.pass(2_999);
    expect(asked).toBe(1);
    await clock.pass(1);
    expect(asked).toBe(2);

    expect(await view.findByText(NOT_MASKED)).toBeTruthy();
    expect(
      view.queryByRole("progressbar", {
        name: "Starting your Windows computer",
      }),
    ).toBeNull();
    await waitFor(() => expect(sockets).toHaveLength(1));
  } finally {
    clock.stop();
  }
});
