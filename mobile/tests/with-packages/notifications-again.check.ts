/**
 * Notifications after signing in again, on a phone that allows them and holds no id of its own (src/notifications.ts):
 * Chats, the page a sign-in opens, offers to turn them on again, and nothing is registered until the person does.
 *
 *   cd mobile && bun test ./tests/with-packages/notifications-again.check.ts
 *
 * The sign-in (src/auth.ts), Chats (app/(tabs)/(conversations)/index.tsx) and push run for real, against a stand-in
 * OpenBot. Only the phone is stood in for: its modules, its secure store and the components it draws, which here draw
 * nothing and say which rows are on the screen.
 */
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

/** Each device registration the phone sent. */
const sent: string[] = [];
/** Whether OpenBot refuses to register this phone. */
let refuses = false;
/** Whether Chats has asked for the person's chats: it is on the screen. */
let chatsOpen = false;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/oauth-authorization-server/api/auth")
      return Response.json({
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        scopes_supported: ["offline_access"],
        code_challenge_methods_supported: ["S256"],
      });
    if (pathname === "/api/auth/oauth2/token")
      return Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
      });
    if (pathname === "/api/me")
      return Response.json({ user: { id: "ada", name: "Ada" } });
    if (pathname === "/api/v2/people/me/organizations")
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
    if (pathname.includes("/people/me/devices/") && request.method === "PUT") {
      const { token } = (await request.json()) as { token: string };
      sent.push(token);
      return refuses
        ? Response.json(
            { detail: "This phone can't be registered.", code: "CONFLICT" },
            {
              status: 409,
              headers: { "content-type": "application/problem+json" },
            },
          )
        : Response.json({ id: "phone", platform: "ios" });
    }
    if (pathname.endsWith("/conversations")) {
      chatsOpen = true;
      return Response.json({ conversations: [], nextCursor: null });
    }
    if (pathname.endsWith("/bots"))
      return Response.json({ bots: [], nextCursor: null });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;

/** The phone's secure store, empty as a phone that lost what it kept finds it. */
const secure = new Map<string, string>();
let permission = "granted";
let askedPermission = 0;
const tokenListeners = new Set<(token: unknown) => void>();

/** The rows on the screen, by title, each with its switch. */
type Row = {
  title: string;
  trailing?: { props: { onValueChange(on: boolean): void } };
};
const rows = new Map<object, Row>();
const row = (title: string) =>
  [...rows.values()].find((each) => each.title === title);
/** What the screen says went wrong. */
let notice: string | undefined;

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);

mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secure.delete(key);
  },
}));
mock.module("expo-crypto", () => ({
  getRandomBytes: (size: number) => new Uint8Array(randomBytes(size)),
  digestStringAsync: async (_algorithm: string, value: string) =>
    createHash("sha256").update(value).digest("base64"),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
  randomUUID: () => crypto.randomUUID(),
}));
mock.module("expo-web-browser", () => ({
  openAuthSessionAsync: async (address: string) => ({
    type: "success",
    url: `openbotmobile://oauth/callback?code=code&state=${new URL(address).searchParams.get("state")}`,
  }),
}));
mock.module("expo-constants", () => ({
  default: {
    expoConfig: {
      ...appConfig,
      extra: { ...appConfig.extra, eas: { projectId: "project_1" } },
    },
  },
}));
mock.module("expo-device", () => ({ isDevice: true }));
// Reached through the phone's reads (queries.ts, main-chat/api.ts, hold-files.ts); this test sends no file.
mock.module("expo-file-system", () => ({ File: class {} }));
mock.module("expo-notifications", () => ({
  getPermissionsAsync: async () => ({ status: permission }),
  requestPermissionsAsync: async () => {
    askedPermission++;
    return { status: permission };
  },
  // As on a phone, asking for the token also tells every listener, and Expo's answer comes over the network after.
  getDevicePushTokenAsync: async () => {
    const token = { type: "ios", data: "device" };
    setTimeout(() => {
      for (const listener of [...tokenListeners]) listener(token);
    }, 0);
    return token;
  },
  getExpoPushTokenAsync: async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { type: "expo", data: "ExponentPushToken[phone]" };
  },
  addPushTokenListener: (listener: (token: unknown) => void) => {
    tokenListeners.add(listener);
    return { remove: () => tokenListeners.delete(listener) };
  },
}));
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  View: children,
  useWindowDimensions: () => ({ width: 393, height: 852 }),
}));
mock.module("react-native-safe-area-context", () => ({
  SafeAreaView: children,
}));
mock.module("uniwind", () => ({
  useCSSVariable: () => [],
  withUniwind: (component: unknown) => component,
}));
mock.module("expo-router", () => ({
  router: {},
  Stack: { Screen: nothing },
  useIsFocused: () => true,
}));
mock.module("heroui-native/button", () => ({ Button: nothing }));
mock.module("../../app/conversation", () => ({ Conversation: nothing }));
mock.module("../../src/header", () => ({
  TabHeading: nothing,
  tabRoot: () => ({}),
  useTabRoot: () => ({}),
}));
// The new design's list, which this test never shows: the switch is off here, as on a server that doesn't offer it.
mock.module("../../src/subthreads/list", () => ({ SubthreadList: nothing }));
mock.module("../../src/subthreads/scope-sheet", () => ({
  ScopeSheet: nothing,
}));
mock.module("../../src/hiding-header", () => ({ useTopRoom: () => 0 }));
mock.module("../../src/icons", () => iconFakes(nothing));
mock.module("../../src/components", () => ({
  ConversationRow: nothing,
  EmptyState: nothing,
  IconButton: nothing,
  LoadMore: nothing,
  Refresh: nothing,
  RowGlyph: nothing,
  SearchField: nothing,
  Toggle: nothing,
  Screen: children,
  ScreenList: (props: { ListHeaderComponent?: ReactNode }) =>
    createElement(Fragment, null, props.ListHeaderComponent),
  Notice: ({ message }: { message?: string }) => {
    useEffect(() => {
      notice = message;
    }, [message]);
    return null;
  },
  ListRow: (props: Row) => {
    useEffect(() => {
      const key = {};
      rows.set(key, props);
      return () => {
        rows.delete(key);
      };
    });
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
const { authClient, signIn } = await import("../../src/auth");
const { setSignedInPerson } = await import("../../src/api");
const { keepPushRegistered } = await import("../../src/notifications");
const { queryClient } = await import("../../src/query-client");
const { default: Chats } = await import(
  "../../app/(tabs)/(conversations)/index"
);

let close: (() => void) | undefined;
/** Signs in, then opens Chats with push kept as the app's layout keeps it (app/_layout.tsx). */
async function signInAndOpen() {
  expect(await signIn()).toBe(true);
  setSignedInPerson("ada");
  const stop = keepPushRegistered();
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
      createElement(Chats),
    ),
  );
  close = () => {
    stop();
    root.unmount();
  };
  await waitUntil(() => chatsOpen, "Chats open", { within: 3_000 });
  await settle();
}
/** Time for whatever the phone would send to reach OpenBot. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

const AGAIN = "Turn notifications on again";
const offered = () =>
  waitUntil(
    async () => Boolean(row(AGAIN)),
    () =>
      `"${AGAIN}" on Chats, which shows ${JSON.stringify([...rows.values()].map((each) => each.title))}`,
    { within: 3_000 },
  );

beforeEach(() => {
  secure.clear();
  sent.length = 0;
  refuses = false;
  chatsOpen = false;
  permission = "granted";
  askedPermission = 0;
  notice = undefined;
});
afterEach(async () => {
  close?.();
  close = undefined;
  await authClient.signOut();
  queryClient.clear();
  await settle();
});

test("signed in on a phone that allows notifications and lost its id, Chats offers them again, and registers once the switch is tapped", async () => {
  await signInAndOpen();
  await offered();
  await settle();
  expect(rows.size).toBe(1);
  expect(sent).toEqual([]);

  row(AGAIN)?.trailing?.props.onValueChange(true);
  await waitUntil(
    async () => !row(AGAIN),
    () => "the offer to go once the phone is registered",
  );
  expect(sent).toEqual(["ExponentPushToken[phone]"]);
  expect(askedPermission).toBe(0);
});

test("a phone that doesn't allow notifications is offered nothing, sends nothing and isn't asked", async () => {
  permission = "denied";
  await signInAndOpen();
  expect(rows.size).toBe(0);
  expect(sent).toEqual([]);
  expect(askedPermission).toBe(0);
});

test("a registration OpenBot refuses says why and isn't sent again by itself", async () => {
  refuses = true;
  await signInAndOpen();
  await offered();
  row(AGAIN)?.trailing?.props.onValueChange(true);
  await waitUntil(
    async () => notice === "This phone can't be registered.",
    () => `the refusal to be said: ${notice}`,
  );
  await settle();
  expect(sent).toEqual(["ExponentPushToken[phone]"]);
  expect(row(AGAIN)).toBeDefined();
});
