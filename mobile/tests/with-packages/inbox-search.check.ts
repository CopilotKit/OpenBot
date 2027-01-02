/**
 * Search in the phone's Inbox, in the new design (src/inbox/inbox-search.tsx), driven for real: the Inbox's bar ends in
 * a Search button, which opens the search; typing a row's title finds it, by the rule the web app's search finds a
 * title by (shared/search-words.ts), and choosing it opens where it is worked on. The rows are the Inbox's own list,
 * read through the generated client from a stand-in OpenBot.
 *
 *   cd mobile && bun test ./tests/with-packages/inbox-search.check.ts
 *
 * Only what needs a phone is stood in for: React Native's views, which here draw nothing and record each control's
 * role, name and handlers; the router, which records where it was sent; the header's glyphs; and the new design's
 * switch, which the server offers.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  mock,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useEffect,
} from "react";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

// It starts a stand-in server: room for a loaded machine.
setDefaultTimeout(15_000);

const entry = (over: Record<string, unknown>) => ({
  kind: "item",
  state: "needs_you",
  speed: "today",
  detail: null,
  ask: "",
  taskId: null,
  conversationId: null,
  raisedAt: "2026-12-31T15:51:00.000Z",
  updatedAt: "2026-12-31T15:51:00.000Z",
  doneAt: null,
  ...over,
});
const bot = (id: string, name: string) => ({
  id,
  name,
  avatarSeed: id,
  role: "holder",
});
/** The design's own rows: one that waits on the person in a conversation, one with none, one a Bot is on. */
const LIST = [
  entry({
    id: "approval:ap_launch",
    kind: "approval",
    sourceId: "ap_launch",
    speed: "now",
    rank: 1,
    title: "Fix the launch email link",
    conversationId: "c_launch",
    bots: [bot("campaign", "Campaign Manager")],
  }),
  entry({
    id: "item:i_vendor",
    sourceId: "i_vendor",
    rank: 2,
    title: "Vendor contract review",
    bots: [bot("ops", "Operations")],
  }),
  entry({
    id: "task:t_signups",
    kind: "task",
    sourceId: "t_signups",
    state: "being_handled",
    rank: 3,
    title: "Signups after the pricing launch",
    conversationId: "c_signups",
    bots: [bot("growth", "Growth Analyst")],
  }),
];

const problem = (status: number, code: string) =>
  Response.json(
    { detail: "Refused.", code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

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
    if (url.pathname === "/api/v2/organizations/org_work/people/me/task-list")
      return Response.json({
        day: {
          date: "2026-12-31",
          timeZone: "America/New_York",
          startsAt: "2026-12-31T05:00:00.000Z",
          endsAt: "2027-01-01T05:00:00.000Z",
        },
        entries: LIST,
        counts: { needsYou: 2, beingHandled: 1, done: 0, now: 1, later: 0 },
        nextCursor: null,
      });
    return problem(404, "NOT_FOUND");
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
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

/** Each control on screen by its name: its role and what pressing or typing in it does. */
type Control = {
  accessibilityRole?: string;
  accessibilityLabel?: string;
  onPress?: () => void;
  onChangeText?: (text: string) => void;
};
const controls = new Map<string, Control>();
/** The headings on screen, in the order they were drawn. */
const headings: string[] = [];

const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
const nothing = () => null;
/** A control: recorded under its name while it is on screen. */
const control = (props: Control & { children?: ReactNode }) => {
  const name = props.accessibilityLabel ?? "";
  if (name) controls.set(name, props);
  useEffect(
    () => () => {
      if (controls.get(name) === props) controls.delete(name);
    },
    [name, props],
  );
  return createElement(Fragment, null, props.children);
};
const text = (props: { accessibilityRole?: string; children?: ReactNode }) => {
  const words = typeof props.children === "string" ? props.children : "";
  useEffect(() => {
    if (props.accessibilityRole !== "header" || !words) return;
    headings.push(words);
    return () => {
      headings.splice(headings.indexOf(words), 1);
    };
  }, [props.accessibilityRole, words]);
  return null;
};

const platform: { OS: "ios" | "android" } = { OS: "ios" };
mock.module("react-native", () => ({
  Platform: platform,
  View: children,
  Pressable: control,
  TextInput: control,
  Text: text,
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
mock.module("uniwind", () => ({
  useCSSVariable: (names: string | string[]) =>
    Array.isArray(names) ? names.map(() => "") : "",
  useResolveClassNames: () => ({}),
  useUniwind: () => ({ theme: "light" }),
}));
mock.module("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
mock.module("../../src/icons", () => iconFakes(nothing));
// A row's moving sweep draws with react-native-svg and Reanimated, which need a phone: it draws nothing here, as the
// header's glyphs do, and the row's own title and mark are what the search is held to.
mock.module("../../src/inbox/sweep-row", () => ({ SweepRow: children }));

/** Where the router was sent, and the options the screen gave its bar. */
const pushed: unknown[] = [];
let barOptions: Record<string, unknown> = {};
mock.module("expo-router", () => ({
  router: { push: (to: unknown) => pushed.push(to) },
  Redirect: nothing,
  Stack: {
    Screen: (props: { options?: Record<string, unknown> }) => {
      barOptions = props.options ?? {};
      return null;
    },
  },
}));
// The new design's switch, which the server offers the person: on, with Inbox served.
mock.module("../../src/use-redesign", () => ({
  useRedesign: () => ({ on: true, inbox: true, requests: false }),
}));

// The real controls this screen draws: the search field, and the header's icon button.
const { SearchField } = await import("../../src/components/search-field");
const { IconButton } = await import("../../src/components/icon-button");
const { cn } = await import("../../src/components/cn");
type ListProps = {
  data: readonly unknown[];
  renderItem: (info: { item: unknown; index: number }) => ReactNode;
  keyExtractor: (item: unknown) => string;
  ListHeaderComponent?: ReactNode;
  ListEmptyComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
};
mock.module("../../src/components", () => ({
  BotOrb: nothing,
  cn,
  Icon: nothing,
  IconButton,
  LoadMore: nothing,
  Notice: nothing,
  Screen: children,
  // A list draws every row it is given, with what heads, ends or stands in for it.
  ScreenList: (props: ListProps) =>
    createElement(
      Fragment,
      null,
      props.ListHeaderComponent,
      props.data.length
        ? props.data.map((item, index) =>
            createElement(
              Fragment,
              { key: props.keyExtractor(item) },
              props.renderItem({ item, index }),
            ),
          )
        : props.ListEmptyComponent,
      props.ListFooterComponent,
    ),
  SearchField,
  Text: text,
}));

(globalThis as { __DEV__?: boolean }).__DEV__ = true;
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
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
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { InboxSearchHeader, InboxSearchScreen } = await import(
  "../../src/inbox/inbox-search"
);

let close: (() => void) | undefined;
async function draw(element: ReactElement) {
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Element);
  await act(async () => {
    root.render(
      createElement(QueryClientProvider, { client: queryClient }, element),
    );
  });
  close = () => act(() => root.unmount());
}

/** Wait until what the screen drew settles on `ready`, reading it again after each turn of the screen. */
async function until(ready: () => boolean) {
  for (let turn = 0; turn < 50 && !ready(); turn++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  expect(ready()).toBe(true);
}

async function type(words: string) {
  const field = controls.get("Search Inbox");
  if (!field?.onChangeText) throw new Error("no search field");
  await act(async () => field.onChangeText?.(words));
}

async function press(name: string) {
  const found = controls.get(name);
  expect(found?.accessibilityRole).toBe("button");
  await act(async () => found?.onPress?.());
}

beforeEach(() => {
  queryClient.clear();
  setSignedInPerson("ada");
  platform.OS = "ios";
});
afterEach(() => {
  close?.();
  close = undefined;
  controls.clear();
  headings.length = 0;
  pushed.length = 0;
  barOptions = {};
});
afterAll(() => {
  queryClient.clear();
  server.stop(true);
});

test("the Inbox's bar ends in Search, a button named Search Inbox that opens the search, on iOS and Android", async () => {
  await draw(createElement(InboxSearchHeader));
  // iOS: a bar button item, set in the bar's glass, with SF Symbols' magnifier.
  const items = (
    barOptions.unstable_headerRightItems as () => {
      type: string;
      accessibilityLabel: string;
      icon: { name: string };
      onPress: () => void;
    }[]
  )();
  expect(
    items.map((item) => [item.type, item.accessibilityLabel, item.icon.name]),
  ).toEqual([["button", "Search Inbox", "magnifyingglass"]]);
  items[0]?.onPress();
  expect(pushed).toEqual(["/inbox-search"]);
  close?.();

  // Android: an icon button in the toolbar.
  platform.OS = "android";
  pushed.length = 0;
  await draw(createElement(InboxSearchHeader));
  const headerRight = barOptions.headerRight as () => ReactElement;
  close?.();
  await draw(headerRight());
  await press("Search Inbox");
  expect(pushed).toEqual(["/inbox-search"]);
});

test("the Inbox, and a finding opened from it, draw the Search button in their bar", () => {
  for (const file of [
    ["src", "inbox", "inbox-screen.tsx"],
    ["app", "check-in-item.tsx"],
  ]) {
    const screen = readFileSync(
      join(import.meta.dir, "..", "..", ...file),
      "utf8",
    );
    expect(screen).toContain("<InboxSearchHeader />");
  }
});

test("typing a row's title finds it, under the tab it is in, and choosing it opens its conversation", async () => {
  await draw(createElement(InboxSearchScreen));
  expect(controls.get("Search Inbox")?.onChangeText).toBeDefined();

  // One character matches nearly everything: nothing yet.
  await type("l");
  expect(controls.has("Fix the launch email link")).toBe(false);

  // Any case, anywhere in the title, with spaces around it: the web app's rule.
  await type("  LAUNCH ");
  await until(() => controls.has("Fix the launch email link"));
  expect(controls.has("Signups after the pricing launch")).toBe(true);
  expect(controls.has("Vendor contract review")).toBe(false);
  expect(headings).toEqual(["For review", "In progress"]);

  await press("Fix the launch email link");
  expect(pushed).toEqual([
    {
      pathname: "/conversation",
      params: { channelId: "c_launch", agentId: "campaign" },
    },
  ]);
});

test("a row with no conversation opens the Inbox on it", async () => {
  await draw(createElement(InboxSearchScreen));
  await type("vendor");
  await until(() => controls.has("Vendor contract review"));
  await press("Vendor contract review");
  expect(pushed).toEqual([
    { pathname: "/approvals", params: { entryId: "item:i_vendor" } },
  ]);
});
