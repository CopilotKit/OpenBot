import type { ChannelActivityEvent } from "@/lib/channels/use-channel-events";

/** The browser's socket, held so the test can speak as the server. */
export class ServerSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: ServerSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState: WebSocket["readyState"] = 1;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    ServerSocket.opened.push(this);
  }
  close() {}
  send() {}
  /** One frame from the server, as the conversation events socket sends it. */
  say(event: ChannelActivityEvent) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  }
}

/** Each document gets its own conversation channel. Restore the runner's
 * constructor before tearing down the HTTP interceptors and then the DOM. */
export function serveConversationSocket() {
  const browser = globalThis as unknown as { WebSocket: typeof WebSocket };
  const original = browser.WebSocket;
  ServerSocket.opened = [];
  browser.WebSocket = ServerSocket;
  return () => {
    ServerSocket.opened = [];
    browser.WebSocket = original;
  };
}
