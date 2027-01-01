/**
 * Every screen today's Account opens is still reachable in the new design, driven for real: Account
 * (app/(tabs)/(account)/account.tsx), its Every Bot page (app/every-bot.tsx) and the Inbox tab's bar
 * (app/(tabs)/(notifications)/_layout.tsx), with the phone's one query cache and the generated client against a
 * stand-in OpenBot that offers the new design or doesn't. Each row and button is pressed and where it goes is
 * recorded. Without the new design, that is today's list; with it, the person's row, Account's rows, Every Bot's rows
 * and the Inbox's buttons must reach every one of those screens. Drop a row anywhere and this fails.
 *
 * Only the phone is stood in for: the rows and the native bar draw nothing and say what is on the screen, the glyphs
 * (react-native-svg needs a phone), the push library, the Appearance control (its own check:
 * account-appearance-help.check.ts) and the share sheet.
 *
 *   cd mobile && bun test ./tests/with-packages/account-reachable.check.ts
 */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useEffect,
} from "react";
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
    // A Chief of Staff not set up yet: today's Account offers it with "Set up".
    if (pathname.endsWith("/people/me/chief-of-staff"))
      return Response.json({ chiefOfStaff: null });
    // This OpenBot deletes accounts: nothing asked for yet.
    if (pathname === "/api/v2/people/me/account-deletion")
      return Response.json({ status: "none" });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** Where the screens sent the person, in order. */
const pushed: string[] = [];

/** What is on the screen: each row or button by title, with its press. */
type Row = { title: string; onPress?: () => void };
const rows = new Map<object, Row>();
const titles = () => [...rows.values()].map((row) => row.title);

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
  getItem: () => null,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
mock.module("expo-router", () => ({
  router: { push: (href: string) => pushed.push(href) },
  useFocusEffect: () => {},
  Redirect: nothing,
  Stack: Object.assign(children, { Screen: nothing }),
}));
// The web app's pages open in the phone's browser, not a screen here (account-organization.check.ts holds them).
mock.module("react-native", () => ({
  View: children,
  Linking: { openURL: async () => {} },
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
  // Notifications' own rows, where Checks across Bots (today's Chief of Staff) lives in the new design.
  BotOrb: nothing,
  Row: listed,
  Rows: children,
  Section: children,
  Toggle: nothing,
}));
mock.module("heroui-native/button", () => ({ Button: nothing }));
mock.module("../../src/menu-row", () => ({ MenuRow: nothing }));
mock.module("../../src/components/status-tint", () => ({
  statusFill: () => "",
}));
// Every glyph the app has, read from its one list, so a row added with a new glyph still loads here.
const glyphs = [
  ...(
    await Bun.file(new URL("../../src/icons.ts", import.meta.url)).text()
  ).matchAll(/default as (Icon\w+)/g),
].map((match) => match[1] as string);
mock.module("../../src/icons", () =>
  Object.fromEntries(glyphs.map((name) => [name, nothing])),
);
mock.module("../../src/account/appearance-row", () => ({
  AccountAppearance: nothing,
}));
mock.module("../../src/account/account-list", () => ({
  AccountHeading: nothing,
  // The person's own row, by what it is rather than their name.
  AccountPerson: (props: { onPress: () => void }) =>
    createElement(listed, { title: "Your profile", onPress: props.onPress }),
  AccountRow: listed,
  AccountPill: nothing,
  AccountCount: nothing,
}));
// The tab's native bar: its buttons, as rows.
mock.module("../../src/header", () => ({
  useHeaderOptions: () => ({}),
  useTabRoot: (
    _route: string,
    buttons: { label: string; onPress: () => void }[] = [],
  ) => {
    useEffect(() => {
      const keys = buttons.map((button) => {
        const key = {};
        rows.set(key, { title: button.label, onPress: button.onPress });
        return key;
      });
      return () => {
        for (const key of keys) rows.delete(key);
      };
    });
    return {};
  },
}));

const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { default: Account } = await import("../../app/(tabs)/(account)/account");
const { default: EveryBot } = await import("../../app/every-bot");
// The part of Notifications that opens the checks across Bots (src/chief-of-staff.tsx), the rest of it being today's.
const { ChiefOfStaffSection: Checks } = await import(
  "../../src/chief-of-staff"
);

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

/** Within the test's own time: the stand-in answers at once. */
const SOON = { within: 3_000 };

let close: (() => void) | undefined;
/** Draw one screen, and wait until what it lists is there. */
async function open(
  screen: ComponentType,
  ready: (shown: string[]) => boolean,
) {
  close?.();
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
      createElement(screen),
    ),
  );
  close = () => root.unmount();
  await waitUntil(
    async () => ready(titles()),
    () => `the screen's rows, which show ${JSON.stringify(titles())}`,
    SOON,
  );
}

/** Press every row on the screen (all but Sign out, which leaves) and say where each went. */
function pressEvery(): Map<string, string> {
  const went = new Map<string, string>();
  for (const row of [...rows.values()]) {
    if (row.title.startsWith("Sign") || !row.onPress) continue;
    pushed.length = 0;
    row.onPress();
    for (const href of pushed) went.set(href, row.title);
  }
  return went;
}

afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
});
afterAll(() => {
  server.stop(true);
});

/** Account has listed everything it lists: the organization, Delete account and, where it is listed, Chief of Staff. */
const accountReady =
  (withChiefOfStaff: boolean) =>
  (shown: string[]): boolean =>
    shown.some((title) => title.startsWith("Organization")) &&
    shown.includes("Delete account") &&
    (!withChiefOfStaff || shown.includes("Chief of Staff"));

/** The screens today's Account opens: every row, the person's details at its head. */
const TODAY = [
  "/chief-of-staff",
  "/connections",
  "/delete-account",
  "/general",
  "/memory",
  "/notification-settings",
  "/organizations",
  "/routines",
  "/rules",
  "/setup/ai",
  "/skills",
];

test("without the new design, Account opens today's screens, exactly", async () => {
  offered = false;
  await open(Account, accountReady(true));
  expect([...pressEvery().keys()].sort()).toEqual(TODAY);
});

test("with the new design, every screen today's Account opens is reachable from Account, its Every Bot page or Notifications", async () => {
  offered = true;
  // The new design's list, headed by the person's own row, once this OpenBot has said it offers it.
  await open(
    Account,
    (shown) => shown.includes("Your profile") && accountReady(false)(shown),
  );
  const account = pressEvery();
  // Chief of Staff isn't Account's any more: it is Checks across Bots, under Notifications.
  expect(titles()).not.toContain("Chief of Staff");
  // Every Bot opens its page, as the design's Your Bots draws it.
  expect(account.has("/every-bot")).toBe(true);
  expect(account.has("/notification-settings")).toBe(true);

  await open(EveryBot, (shown) => shown.length > 0);
  const everyBot = pressEvery();

  await open(Checks, (shown) => shown.length > 0);
  const checks = pressEvery();

  const reachable = new Set([
    ...account.keys(),
    ...everyBot.keys(),
    ...checks.keys(),
  ]);
  const lost = TODAY.filter((href) => !reachable.has(href));
  expect(lost).toEqual([]);
  // Where each lives now: the person's row opens General, Every Bot's page what every Bot works with, and
  // Notifications the checks across Bots.
  expect(account.get("/general")).toBe("Your profile");
  expect([...everyBot.keys()].sort()).toEqual([
    "/connections",
    "/memory",
    "/routines",
    "/rules",
    "/setup/ai",
    "/skills",
  ]);
  expect(checks.has("/chief-of-staff")).toBe(true);
});
