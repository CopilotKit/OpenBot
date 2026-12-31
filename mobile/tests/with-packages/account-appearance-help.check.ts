/**
 * Account's Appearance and Help, in the new design (app/(tabs)/(account)/account.tsx), driven for real: the screen,
 * the phone's one query cache and the generated client against a stand-in OpenBot that offers the new design or
 * doesn't, the Appearance row with its store (src/use-appearance.ts), and the root layout's rule that draws the choice
 * only where the new design is offered. Only the phone is stood in for: its secure store (strings by key, as the real
 * one keeps them), Uniwind's setTheme (recorded), the native segmented control and the rows, which draw nothing and
 * say what is on the screen.
 *
 *   cd mobile && bun test ./tests/with-packages/account-appearance-help.check.ts
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";

/** Whether the stand-in OpenBot offers the new design. */
let offered = true;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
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
    if (pathname === "/api/v2/organizations/org_work/deployment")
      return Response.json({
        redesign: offered,
        hostedSignIn: true,
        bugReports: true,
      });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** The phone's secure store. */
const secure = new Map<string, string>();
/** Every theme Uniwind was told to draw, in order. */
const drawn: string[] = [];
/** Where the screen sent the person. */
const pushed: string[] = [];

/** What is on the screen: each row by title, with its press; the segmented control's props. */
type Row = { title: string; onPress?: () => void };
const rows = new Map<object, Row>();
const titles = () => [...rows.values()].map((row) => row.title);
const row = (title: string) =>
  [...rows.values()].find((each) => each.title === title);
type Choices = {
  accessibilityLabel?: string;
  values?: string[];
  selectedIndex?: number;
  onChange?: (event: {
    nativeEvent: { selectedSegmentIndex: number; value: string };
  }) => void;
};
let choices: Choices | undefined;

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
/** A row that says it is on the screen while it is. */
const listed = (props: Row) => {
  useEffect(() => {
    const key = {};
    rows.set(key, props);
    return () => {
      rows.delete(key);
    };
  });
  return null;
};

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    useSession: () => ({
      data: { user: { id: "ada", name: "Ada", email: "ada@example.com" } },
    }),
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
    signOut: async () => {},
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItem: (key: string) => secure.get(key) ?? null,
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secure.delete(key);
  },
}));
mock.module("uniwind", () => ({
  Uniwind: { setTheme: (theme: string) => drawn.push(theme) },
  useUniwind: () => ({ theme: "light" }),
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
mock.module("expo-router", () => ({
  router: { push: (href: string) => pushed.push(href) },
  useFocusEffect: () => {},
}));
mock.module("react-native", () => ({ View: children }));
mock.module("@expo/ui/community/segmented-control", () => ({
  default: (props: Choices) => {
    useEffect(() => {
      choices = props;
      return () => {
        choices = undefined;
      };
    });
    return null;
  },
}));
mock.module("../../src/notifications", () => ({
  unregisterPush: async () => {},
}));
mock.module("../../src/share-details", () => ({
  useShareDetails: () => () => {},
  VERSION_LINE: "OpenBot Mobile v1.5.0",
}));
mock.module("../../src/components", () => ({
  Icon: nothing,
  ListHeading: nothing,
  Notice: nothing,
  PersonAvatar: nothing,
  ScrollScreen: children,
  SettingRow: listed,
  Text: nothing,
}));
// Each glyph Account and its Appearance row draw (Tabler's draw with react-native-svg, which needs a phone).
mock.module("../../src/icons", () => ({
  IconBell: nothing,
  IconBook: nothing,
  IconBrain: nothing,
  IconBug: nothing,
  IconBuilding: nothing,
  IconChecks: nothing,
  IconClock: nothing,
  IconColorFilter: nothing,
  IconHelpCircle: nothing,
  IconHierarchy2: nothing,
  IconLogout: nothing,
  IconPlug: nothing,
  IconSettings: nothing,
  IconSparkles: nothing,
  IconTrash: nothing,
}));
mock.module("../../src/account/account-list", () => ({
  AccountHeading: nothing,
  AccountPerson: nothing,
  AccountRow: listed,
}));

const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { useAppearanceOffered } = await import("../../src/use-appearance");
const { APPEARANCE_KEY } = await import("../../src/appearance");
const { default: Account } = await import("../../app/(tabs)/(account)/account");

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

/** The root layout's part: the choice drawn only where the new design is offered (app/_layout.tsx). */
function Layout() {
  useAppearanceOffered(true);
  return createElement(Account);
}

/** Within the test's own time: the stand-in answers at once. */
const SOON = { within: 3_000 };

let close: (() => void) | undefined;
async function openAccount() {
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
      createElement(Layout),
    ),
  );
  close = () => root.unmount();
  // Account lists its rows once the organization has answered.
  await waitUntil(
    async () => titles().some((title) => title.startsWith("Organization")),
    () => `Account's rows, which show ${JSON.stringify(titles())}`,
    SOON,
  );
}

beforeEach(() => {
  pushed.length = 0;
});
afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
});
afterAll(() => {
  server.stop(true);
});

test("with the new design, Appearance and Help are on Account; choosing Dark draws it at once and keeps it on this phone", async () => {
  offered = true;
  await openAccount();
  await waitUntil(
    async () => Boolean(choices && row("Help")),
    () => `Appearance and Help, on ${JSON.stringify(titles())}`,
    SOON,
  );
  expect(choices?.accessibilityLabel).toBe("Appearance");
  expect(choices?.values).toEqual(["Light", "Dark", "System"]);
  // A fresh phone follows the system.
  expect(choices?.selectedIndex).toBe(2);
  expect(drawn).toEqual([]);

  choices?.onChange?.({
    nativeEvent: { selectedSegmentIndex: 1, value: "Dark" },
  });
  await waitUntil(
    async () => choices?.selectedIndex === 1,
    () => `Dark picked: ${choices?.selectedIndex}`,
    SOON,
  );
  expect(drawn).toEqual(["dark"]);
  await waitUntil(
    async () => secure.get(APPEARANCE_KEY) === "dark",
    () => `kept: ${secure.get(APPEARANCE_KEY)}`,
    SOON,
  );

  row("Help")?.onPress?.();
  expect(pushed).toEqual(["/help"]);
});

test("without the new design, Account has neither row, and a choice kept earlier isn't drawn", async () => {
  offered = false;
  await openAccount();
  // Today's Account: its own rows, drawn by SettingRow.
  expect(titles()).toContain("General");
  expect(choices).toBeUndefined();
  expect(row("Help")).toBeUndefined();
  // The kept Dark gives way to the phone's own setting, and is still kept for when the new design is offered.
  await waitUntil(
    async () => drawn.at(-1) === "system",
    () => `drawn: ${JSON.stringify(drawn)}`,
    SOON,
  );
  expect(secure.get(APPEARANCE_KEY)).toBe("dark");
});
