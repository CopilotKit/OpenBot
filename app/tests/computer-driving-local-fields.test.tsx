import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { BotBrowserBar } from "@/components/computer/bot-browser";
import { LiveScreen } from "@/components/computer/live-screen";
import { learningKeys } from "@/lib/learning/queries";
import { queryClient } from "@/query-client";
import {
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
  preferencesResponse,
} from "./accounts-api";

/** Record in the Bot's browser, at the API's address: a start sent to today's reaches nothing here. */
const RECORDING =
  "/api/v2/organizations/default/computers/fields-test/browser/recording";

/**
 * This page's own fields while a person drives a Bot's browser.
 *
 * LiveScreen used to take every keystroke on the window while someone held the wheel, because its canvas could not
 * hold focus. The full-size view also carries fields of its own, the name of a task to record and the secret box, and
 * taking their keys left them dead: typing into the name did nothing, and every letter went to the Bot's browser
 * instead. The screen now takes only the keys aimed at it, once a click (or Tab) has given it the focus. And Record, a
 * Base UI Button, defaults to type="button", so pressing it never submitted the form and no recording ever started.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static latest: SocketDouble | undefined;

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];

  constructor(_url: string) {
    SocketDouble.latest = this;
    queueMicrotask(() => this.onopen?.());
  }

  send(payload: string) {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  close() {
    this.readyState = SocketDouble.CLOSED;
    this.onclose?.();
  }
}

const requests: { method: string; url: string; body: unknown }[] = [];

let originalWebSocket: typeof WebSocket;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register();
  originalWebSocket = globalThis.WebSocket;
  originalFetch = globalThis.fetch;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (url.includes("/control"))
      return Response.json({ holder: "human", transitioning: false });
    // A person who has already answered whether to narrate, so Record starts at once rather than asking.
    if (url === ME_PATH)
      return meResponse({
        user: { id: "me", email: "me@example.com", role: "user" },
      });
    if (url === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: false,
          narration: "off",
        },
      });
    if (url === RECORDING) return Response.json(held);
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  requests.length = 0;
  SocketDouble.latest = undefined;
});

afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The Bot's browser while the person drives it, as the server answers for them. */
const held: BotBrowserApiState = {
  open: true,
  tabs: [],
  recorder: {
    connected: false,
    phase: "idle",
    actions: 0,
    narration: "external",
  },
  mine: true,
  recordingIsMine: false,
};

function Field() {
  const [value, setValue] = useState("");
  return (
    <input
      aria-label="Task name"
      value={value}
      onChange={(event) => setValue(event.target.value)}
    />
  );
}

async function driving(extra?: React.ReactNode) {
  // The organization has Learning, so Record is offered: the server said so (`learning` on the deployment).
  queryClient.setQueryData(learningKeys.offered, true);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <LiveScreen computerId="fields-test" driving />
      {extra}
    </QueryClientProvider>,
  );
  await waitFor(() => expect(SocketDouble.latest).toBeDefined());
  const socket = SocketDouble.latest as SocketDouble;
  // Input is sent only once ownership is confirmed; wait for the screen to say so.
  await waitFor(() =>
    expect(document.querySelector("canvas")?.dataset.connected).toBe("true"),
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  return { socket, view, user };
}

test("typing into a field on this page while driving fills it and sends nothing", async () => {
  const { socket, view, user } = await driving(<Field />);
  const field = view.getByLabelText("Task name") as HTMLInputElement;

  await user.click(field);
  await user.keyboard("Find an invoice");

  expect(field.value).toBe("Find an invoice");
  expect(socket.sent).toEqual([]);
});

test("a paste into a field on this page stays in the field", async () => {
  const { socket, view } = await driving(<Field />);
  const field = view.getByLabelText("Task name");
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: () => "invoice" },
  });

  field.dispatchEvent(paste);

  expect(paste.defaultPrevented).toBe(false);
  expect(socket.sent).toEqual([]);
});

test("keys typed after clicking the screen go to the Bot's browser, with no second click", async () => {
  const { socket, user } = await driving(<Field />);

  await user.click(document.querySelector("canvas") as HTMLCanvasElement);
  await user.keyboard("a");

  // The key, not its legacy code, which the test DOM's keyboard leaves at zero (live-screen-keyboard.test.tsx pins it).
  expect(
    socket.sent.map(({ windowsVirtualKeyCode: _zero, ...sent }) => sent),
  ).toEqual([
    {
      type: "key",
      event: "down",
      key: "a",
      code: "KeyA",
      text: "a",
      modifiers: 0,
    },
    { type: "key", event: "up", key: "a", code: "KeyA", modifiers: 0 },
  ]);
});

test("a key with nothing focused, or a button focused, stays on this page", async () => {
  const { socket } = await driving(<button type="button">Hand back</button>);
  const nowhere = new KeyboardEvent("keydown", {
    key: "a",
    code: "KeyA",
    keyCode: 65,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(nowhere);
  const button = document.querySelector("button") as HTMLButtonElement;
  button.focus();
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    bubbles: true,
    cancelable: true,
  });
  button.dispatchEvent(enter);

  expect(nowhere.defaultPrevented).toBe(false);
  expect(enter.defaultPrevented).toBe(false);
  expect(socket.sent).toEqual([]);
});

test("naming a task and pressing Record starts a recording", async () => {
  const { socket, view, user } = await driving(
    <BotBrowserBar botId="fields-test" state={held}>
      <div />
    </BotBrowserBar>,
  );

  await waitFor(() =>
    expect(requests.some((request) => request.url === PREFERENCES_PATH)).toBe(
      true,
    ),
  );
  // Record, at the end of the browser's toolbar, opens a small popover to name the task in.
  await user.click(view.getByRole("button", { name: "Record" }));
  await user.click(await view.findByLabelText("Task name"));
  await user.keyboard("Find an invoice");
  await user.click(view.getByRole("button", { name: "Start recording" }));

  await waitFor(() =>
    expect(
      requests.filter(
        (request) => request.method === "POST" && request.url === RECORDING,
      ),
    ).toEqual([
      {
        method: "POST",
        url: RECORDING,
        body: {
          action: "start",
          title: "Find an invoice",
          language: navigator.language,
        },
      },
    ]),
  );
  expect(socket.sent.filter((message) => message.type === "key")).toEqual([]);
});
