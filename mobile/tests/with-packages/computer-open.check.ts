/**
 * Opening a Bot's computer on the phone (app/computer.tsx) takes nothing and starts nothing: Take control does.
 *
 *   cd mobile && bun test ./tests/with-packages/computer-open.check.ts
 *
 * It used to take control the moment it opened, which paused the Bot mid-task and started a computer that was off, and
 * its live screen's socket started one that was off as well, since the socket finds the computer it opens on. The
 * screen (app/computer.tsx), the generated client and TanStack Query run for real against a stand-in OpenBot that
 * records every request. Only the phone is stood in for: its modules, its socket and the components it draws, which draw
 * nothing and say what they hold.
 */
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";

/** Every write that reached OpenBot, as `METHOD path`, in the order it came. */
const writes: string[] = [];
/** Every read that reached OpenBot, as its path. */
const reads: string[] = [];
/** Where the computer is. Taking control starts one that is off, as the server does. */
let computerState: "absent" | "ready" = "absent";
let holder: "bot" | "human" = "bot";
/** The person's request for the wheel: none until they ask, as the server answers. */
let asked: "waiting" | "taken" | null = null;

const control = () => ({
  holder,
  since: "2026-12-31T00:00:00.000Z",
  requested: asked === "waiting",
  transitioning: false,
  request: asked
    ? { id: "r1", status: asked, reason: "", source: "manual" }
    : null,
});

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const path = url.pathname.replace("/api/v2/organizations/org_work", "");
    if (request.method === "GET") reads.push(path);
    else writes.push(`${request.method} ${path}`);
    if (path === "/computers/ada/control" && request.method === "GET")
      return Response.json(control());
    if (path === "/computers/ada/control/request") {
      asked = "waiting";
      return Response.json(control());
    }
    if (path === "/computers/ada/control/take") {
      holder = "human";
      asked = "taken";
      computerState = "ready";
      return Response.json(control());
    }
    if (path === "/computers/ada/control/release") {
      holder = "bot";
      asked = null;
      return Response.json(control());
    }
    if (path === "/computers/ada/screenshot")
      return Response.json(
        computerState === "ready"
          ? { base64: "AAAA", width: 1280, height: 800 }
          : { ready: false, state: computerState },
      );
    return Response.json(
      { detail: "Not found.", code: "NOT_FOUND", status: 404 },
      { status: 404, headers: { "content-type": "application/problem+json" } },
    );
  },
});
const origin = `http://127.0.0.1:${server.port}`;

/** The live screen's sockets the phone opened, by address. */
const sockets: string[] = [];
class SocketStandIn {
  onmessage: unknown = null;
  onerror: unknown = null;
  onclose: unknown = null;
  constructor(url: string) {
    sockets.push(url);
  }
  send() {}
  close() {}
}
Object.assign(globalThis, { WebSocket: SocketStandIn });

/** The buttons on the screen, by what they say. */
const buttons = new Map<
  string,
  { onPress?: () => void; isDisabled?: boolean }
>();
/** The words on the screen. */
const words = new Set<string>();

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
const said = (node: ReactNode) =>
  (Array.isArray(node) ? node : [node])
    .filter((part) => typeof part === "string")
    .join("");

mock.module("../../src/auth", () => ({
  serverUrl: origin,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
    useSession: () => ({ data: { user: { id: "ada" } }, isPending: false }),
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
mock.module("expo-router", () => ({
  Redirect: nothing,
  useLocalSearchParams: () => ({ botId: "ada" }),
}));
mock.module("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove() {} }),
  },
  Dimensions: { get: () => ({ width: 393, height: 852 }) },
  PixelRatio: { get: () => 3 },
  Image: nothing,
  Pressable: children,
  View: children,
}));
mock.module("heroui-native/button", () => ({
  Button: (props: {
    children?: ReactNode;
    onPress?: () => void;
    isDisabled?: boolean;
  }) => {
    const name = said(props.children);
    useEffect(() => {
      buttons.set(name, props);
      return () => {
        buttons.delete(name);
      };
    });
    return null;
  },
}));
mock.module("heroui-native/input", () => ({ Input: nothing }));
mock.module("heroui-native/label", () => ({ Label: children }));
mock.module("heroui-native/text-field", () => ({ TextField: children }));
mock.module("../../src/components", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  Notice: nothing,
  ScrollScreen: children,
  Text: (props: { children?: ReactNode }) => {
    const text = said(props.children);
    useEffect(() => {
      words.add(text);
      return () => {
        words.delete(text);
      };
    }, [text]);
    return null;
  },
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
// Nothing on the screen draws an element, so React asks this of the page and nothing more.
const page = {
  nodeType: 9,
  activeElement: null,
  addEventListener() {},
  removeEventListener() {},
};
Object.assign(globalThis, {
  window: globalThis,
  HTMLIFrameElement: class {},
  document: { ...page, documentElement: {} },
});
const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { default: ComputerScreen } = await import("../../app/computer");

let close: (() => void) | undefined;
function open() {
  setSignedInPerson("ada");
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Element);
  root.render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ComputerScreen),
    ),
  );
  close = () => root.unmount();
}
/** Time for whatever the phone would send to reach OpenBot. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const OFF =
  "The Bot's computer is off. It starts when the Bot next uses it, or when you take control.";

beforeEach(() => {
  writes.length = 0;
  reads.length = 0;
  sockets.length = 0;
  computerState = "absent";
  holder = "bot";
  asked = null;
});
afterEach(async () => {
  close?.();
  close = undefined;
  queryClient.clear();
  await settle();
});

test("opening a Bot's computer that is off takes nothing and opens no screen; Take control does both, and leaving hands it back", async () => {
  open();
  await waitUntil(
    async () => words.has(OFF),
    () =>
      `the screen to say the computer is off: ${JSON.stringify([...words])}`,
  );
  await waitUntil(
    async () => buttons.get("Take control")?.isDisabled === false,
    "Take control to be ready",
  );
  await settle();
  // Read, and nothing else: no control asked for or taken, and no live screen, whose socket would start the computer.
  expect(writes).toEqual([]);
  expect(sockets).toEqual([]);
  expect(reads).toContain("/computers/ada/screenshot");

  buttons.get("Take control")?.onPress?.();
  await waitUntil(
    async () => sockets.length === 1,
    () => `the live screen to open once control is taken: ${writes}`,
  );
  expect(writes).toEqual([
    "POST /computers/ada/control/request",
    "POST /computers/ada/control/take",
  ]);
  expect(sockets[0]).toEndWith(
    "/api/v2/organizations/org_work/computers/ada/screen",
  );
  expect(words.has(OFF)).toBe(false);

  // Leaving hands back what was taken here.
  close?.();
  close = undefined;
  await waitUntil(
    async () => writes.includes("POST /computers/ada/control/release"),
    "control to be handed back on leaving",
  );
});

test("opening a Bot's computer that is up shows its screen live, and still takes nothing", async () => {
  computerState = "ready";
  open();
  await waitUntil(async () => sockets.length === 1, "the live screen to open");
  await settle();
  expect(writes).toEqual([]);
  expect(words.has(OFF)).toBe(false);
  close?.();
  close = undefined;
  await settle();
  // Nothing was taken, so nothing is handed back.
  expect(writes).toEqual([]);
});
