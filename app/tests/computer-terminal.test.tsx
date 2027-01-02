import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { LiveTerminal } from "@/components/computer/live-terminal";

/**
 * The Terminal tab's terminal, attached to its socket as the browser attaches it.
 *
 * The socket stands in for the server's proxy and speaks its protocol: a snapshot, the screen's bytes as binary, then
 * `ready`, then live bytes. What is pinned is that the terminal connects to the Bot's terminal path, draws the bytes it
 * is sent, acknowledges them, and sends the person's typing only while they hold the wheel.
 */

class SocketDouble {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static latest: SocketDouble | undefined;

  readyState = SocketDouble.OPEN;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];

  constructor(readonly url: string) {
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

  receive(data: string | Uint8Array) {
    this.onmessage?.({
      data:
        typeof data === "string"
          ? data
          : data.buffer.slice(
              data.byteOffset,
              data.byteOffset + data.byteLength,
            ),
    });
  }
}

let originalWebSocket: typeof WebSocket;

beforeAll(() => {
  GlobalRegistrator.register();
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  SocketDouble.latest = undefined;
  document.body.style.letterSpacing = "";
});

afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

const bytes = (text: string) => new TextEncoder().encode(text);

/** The text xterm.js has drawn, row by row. */
function drawn(container: HTMLElement): string {
  return [...container.querySelectorAll(".xterm-rows > div")]
    .map((row) => row.textContent ?? "")
    .join("\n");
}

async function attached(driving: boolean) {
  const view = render(
    <LiveTerminal computerId="notes-bot" driving={driving} />,
  );
  await waitFor(() => expect(SocketDouble.latest).toBeDefined());
  const socket = SocketDouble.latest as SocketDouble;
  act(() => {
    socket.receive(JSON.stringify({ type: "snapshot", cols: 80, rows: 24 }));
    socket.receive(
      bytes("~ $ echo hello from the bot\r\nhello from the bot\r\n~ $ "),
    );
    socket.receive(JSON.stringify({ type: "ready" }));
  });
  return { view, socket };
}

test("it connects to the Bot's terminal and draws what the shell prints", async () => {
  const { view, socket } = await attached(false);
  expect(socket.url).toEndWith(
    "/api/v2/organizations/default/computers/notes-bot/terminal",
  );
  expect(socket.binaryType).toBe("arraybuffer");
  await waitFor(() =>
    expect(drawn(view.container)).toContain("hello from the bot"),
  );
  // What it drew is acknowledged, which is what keeps the computer sending.
  await waitFor(() =>
    expect(socket.sent.some((message) => message.type === "ack")).toBe(true),
  );
});

/**
 * The box the terminal fits, and the width of one character cell, as people see them. The boxes are the Computer
 * panel's terminal at a 390 and a 1440 window (the panel's width less the terminal's 10px padding each side). The cells
 * are the 13px monospace the terminal is set in, measured in real browsers: SF Mono where WebKit draws `ui-monospace`,
 * Menlo where Chromium falls back to it. The terminal is dark in both of the app's themes, in the same font.
 */
const SEEN = [
  { screen: 390, box: 333, font: "SF Mono", cell: 8.03 },
  { screen: 390, box: 333, font: "Menlo", cell: 7.83 },
  { screen: 1440, box: 430, font: "SF Mono", cell: 8.03 },
  { screen: 1440, box: 430, font: "Menlo", cell: 7.83 },
];
/** xterm.js's scrollbar, which its fit add-on leaves out of the width (ViewportConstants.DEFAULT_SCROLL_BAR_WIDTH). */
const SCROLLBAR = 14;

/** The app's body text spacing in the new design, from its own tokens: `--text-body--letter-spacing` of `--text-body`. */
function bodyLetterSpacing(): string {
  const css = readFileSync(
    resolve(import.meta.dir, "../src/redesign.css"),
    "utf8",
  );
  const em = Number(
    /--text-body--letter-spacing:\s*(-?[\d.]+)em/.exec(css)?.[1],
  );
  const rem = Number(/--text-body:\s*([\d.]+)rem/.exec(css)?.[1]);
  expect(Number.isFinite(em) && Number.isFinite(rem)).toBe(true);
  return `${em * rem * 16}px`;
}

/**
 * Cut at a wrap, a character went missing: "shell, so" showed as "shel" and ", so". The fit add-on gives the terminal as
 * many columns as cells fit the box, and the DOM renderer draws each cell at the measured width plus a correcting
 * letter-spacing: the cell width less what a character measured in its hidden measuring span. That span sits inside the
 * page, so it took the page's own letter-spacing (the new design's body text is -0.015em), and every cell was drawn that
 * much wider than the terminal counts it. Over a row, the last column ran past the row's edge and was cut off.
 *
 * What is pinned: the terminal measures its characters with nothing of the page's spacing in them, so at each width and
 * font people see, every column the terminal wraps at is drawn, and a long command wraps with no character lost.
 */
test("a long line wraps with no character lost, at the widths and fonts people see", async () => {
  document.body.style.letterSpacing = bodyLetterSpacing();
  const { view } = await attached(false);
  const measuring = view.container.querySelector(
    ".xterm-width-cache-measure-container .xterm-char-measure-element",
  ) as HTMLElement;
  expect(measuring).toBeTruthy();
  // "normal" is no spacing.
  const carried =
    Number.parseFloat(getComputedStyle(measuring).letterSpacing) || 0;

  const line =
    "~ $ end=$((SECONDS+120)); n=0; while [ $SECONDS -lt $end ]; do n=$((n+1)); done; echo counted $n";
  for (const { screen, box, font, cell } of SEEN) {
    // The fit add-on's columns (FitAddon.proposeDimensions).
    const cols = Math.floor((box - SCROLLBAR) / cell);
    // Each cell as the DOM renderer draws it: the character, plus the cell width less the character as measured.
    const drawnCell = cell - carried;
    // Each row is `cols` cells wide and cuts off what runs past it.
    const shown = Math.min(cols, Math.floor((cols * cell) / drawnCell + 1e-9));
    const rows: string[] = [];
    for (let at = 0; at < line.length; at += cols)
      rows.push(line.slice(at, at + cols).slice(0, shown));
    expect({ screen, font, seen: rows.join("") }).toEqual({
      screen,
      font,
      seen: line,
    });
  }
});

test("typing reaches the shell only while the person holds the wheel", async () => {
  const watching = await attached(false);
  const textarea = () =>
    watching.view.container.querySelector("textarea") as HTMLTextAreaElement;
  await waitFor(() => expect(textarea()).toBeTruthy());
  textarea().dispatchEvent(
    new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true }),
  );
  expect(watching.socket.sent.filter((m) => m.type === "input")).toEqual([]);

  watching.view.rerender(<LiveTerminal computerId="notes-bot" driving />);
  await waitFor(() => expect(document.activeElement).toBe(textarea()));
  textarea().dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      bubbles: true,
    }),
  );
  await waitFor(() =>
    expect(watching.socket.sent.filter((m) => m.type === "input")).toEqual([
      { type: "input", data: "\r" },
    ]),
  );
});
