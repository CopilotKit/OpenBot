/**
 * The Subthreads tab's title chooses whose subthreads are shown, and one Bot's list starts with its chat, its settings
 * and New subthread, in the new design, driven for real: the sign-in (src/auth.ts), the Subthreads tab
 * (app/(tabs)/(conversations)/index.tsx), its list (src/subthreads/list.tsx), the chooser's sheet
 * (src/subthreads/scope-sheet.tsx) and the Bot's header (src/subthreads/bot-header.tsx), the generated client and the
 * phone's query cache, against a stand-in OpenBot that offers the new design and records what reaches it.
 *
 *   cd mobile && bun test ./tests/with-packages/subthread-scope.check.ts
 *
 * Only the phone is stood in for: its modules, its secure store, and the components it draws, which here draw nothing
 * and say which buttons are on the screen, by their names for a screen reader.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

const bot = (id: string, name: string) => ({
  id,
  name,
  avatarSeed: id,
  finish: null,
  hidden: false,
  pinned: false,
  createdAt: "2026-12-01T09:00:00.000Z",
  lastConversationAt: null,
});
const BOTS = [
  bot("bot_sales", "Sales"),
  bot("bot_growth", "Growth Analyst"),
  { ...bot("bot_secret", "Secret"), hidden: true },
];
/** A subthread with one Bot, as listConversations sends it. */
const subthread = (id: string, botId: string, summary: string) => ({
  id,
  name: summary,
  botIds: [botId],
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: "2026-12-31T10:00:00.000Z",
  summary,
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: "2026-12-31T09:00:00.000Z",
  pinned: false,
  lastReadAt: null,
  canRename: true,
  task: false,
  work: [],
  main: false,
  driver: "person",
});
const SUBTHREADS = [
  subthread("s_sales", "bot_sales", "Renewal pricing for Acme"),
  subthread("s_growth", "bot_growth", "Signups after the pricing launch"),
];
/**
 * A shared conversation a colleague started with their own Bot first and Sales second, the person in it, nobody having
 * written in it yet: no name, no first words. The server names who else is in it, as this person may see them.
 */
const SHARED_ROW = {
  ...subthread("s_shared", "bot_theirs", ""),
  name: "Their Bot, Sales",
  botIds: ["bot_theirs", "bot_sales"],
  summary: null,
  lastMessageAt: null,
  shared: true,
  others: { names: ["Jordan Rivera", "Sales"], more: 0 },
};
/** Whether the server has the shared conversation to list. */
let withShared = false;
/** The words each search sent (`q`). */
const searchedFor: string[] = [];
/**
 * Whether the server's search (listConversations `q`, as the phone sends it) finds a conversation: what it is called,
 * its first words, the last thing said or its Bots' names hold the words, or, for one with no name and no first words,
 * anybody else in it (`others`) does. As the server's conversation-called-by-others test answers.
 */
function searchFinds(
  one: {
    name: string;
    summary: string | null;
    opening: string | null;
    lastMessage: string | null;
    others?: { names: string[] };
  },
  q: string,
): boolean {
  const holds = (text: string | null | undefined) =>
    (text ?? "").toLowerCase().includes(q.toLowerCase());
  return (
    holds(one.summary) ||
    holds(one.opening) ||
    holds(one.lastMessage) ||
    holds(one.name) ||
    (!one.summary?.trim() &&
      !one.opening?.trim() &&
      (one.others?.names ?? []).some(holds))
  );
}
/** Whether each read of the list asked for shared conversations only. */
const sharedAsked: boolean[] = [];
/** Whether Sales's main chat holds something new, as the server says it. */
let mainUnread = true;
/** Sales's main chat, listed among its conversations as the server lists it: marked `main`, with `unread`. */
const mainChat = () => ({
  ...subthread("main_bot_sales", "bot_sales", "Sales"),
  main: true,
  unread: mainUnread,
});

/** Whose subthreads each read asked for: a Bot's id, or "every" for none named. */
const listedFor: string[] = [];
/** The Bots whose main chat was opened. */
const mainOpened: string[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;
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
    if (pathname.endsWith("/deployment"))
      return Response.json({
        redesign: true,
        mainConversations: true,
        personalOrder: true,
        requests: false,
        inbox: false,
        listFilters: true,
      });
    if (pathname.endsWith("/bot-order"))
      return Response.json({
        entries: [
          {
            kind: "group",
            group: {
              id: "g1",
              name: "Go to market",
              folded: false,
              bots: [{ botId: "bot_growth", pinned: false, placed: true }],
            },
          },
          {
            kind: "bot",
            bot: { botId: "bot_sales", pinned: false, placed: true },
          },
        ],
      });
    if (pathname.endsWith("/bots"))
      return Response.json({ bots: BOTS, nextCursor: null });
    const main = /\/bots\/([^/]+)\/main-conversation$/.exec(pathname)?.[1];
    if (main) {
      mainOpened.push(main);
      return Response.json({
        conversation: {
          ...subthread(`main_${main}`, main, ""),
          main: true,
        },
        created: false,
      });
    }
    if (pathname.endsWith("/conversations") && request.method === "GET") {
      const botId = url.searchParams.get("botId");
      listedFor.push(botId ?? "every");
      // `shared=true`, as the real server reads it: only the conversations somebody else is in.
      const onlyShared = url.searchParams.get("shared") === "true";
      sharedAsked.push(onlyShared);
      const q = url.searchParams.get("q");
      if (q) searchedFor.push(q);
      const every = [
        mainChat(),
        ...SUBTHREADS,
        ...(withShared ? [SHARED_ROW] : []),
      ];
      return Response.json({
        conversations: every.filter(
          (one) =>
            (!botId || one.botIds.includes(botId)) &&
            (!onlyShared || ("shared" in one && one.shared === true)) &&
            (!q || searchFinds(one, q)),
        ),
        nextCursor: null,
      });
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;

const secure = new Map<string, string>();
/** Where the app went: each router.push, as given. */
const pushed: unknown[] = [];
/** The Subthreads tab's bar, as the tab asked for it (src/header.tsx's useTabRoot). */
type Chooser = { title: string; label: string; onPress: () => void };
let bar: { actions: { label: string }[]; chooser?: Chooser } = { actions: [] };
/** The buttons on the screen, by their names for a screen reader. */
const buttons = new Map<
  string,
  { onPress?: () => void; selected?: boolean; hint?: string }
>();
/** Where the app went in place of the screen it was on: each router.replace. */
const replaced: unknown[] = [];
/** The address's parameters, for a screen opened at one. */
let params: Record<string, string> = {};
/** The titles of the subthread rows drawn. */
const drawn = new Set<string>();
/** The header's search field, as the tab set it up. */
type SearchBar = {
  onFocus?: () => void;
  onChangeText?: (event: { nativeEvent: { text: string } }) => void;
};
let searchBar: SearchBar | undefined;

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
/** A button: on the screen while it is drawn, under its name. */
function Pressable(props: {
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: { selected?: boolean };
  onPress?: () => void;
  children?: ReactNode;
}) {
  const label = props.accessibilityLabel;
  useEffect(() => {
    if (!label) return;
    buttons.set(label, {
      onPress: props.onPress,
      selected: props.accessibilityState?.selected,
      hint: props.accessibilityHint,
    });
    return () => {
      buttons.delete(label);
    };
  });
  return createElement(Fragment, null, props.children);
}
const press = (label: string) => {
  const button = buttons.get(label);
  if (!button?.onPress) throw new Error(`no "${label}" on the screen`);
  button.onPress();
};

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
mock.module("expo-file-system", () => ({ File: class {} }));
// A phone that doesn't allow notifications: nothing about them on the screen.
mock.module("expo-notifications", () => ({
  getPermissionsAsync: async () => ({ status: "denied" }),
  requestPermissionsAsync: async () => ({ status: "denied" }),
  addPushTokenListener: () => ({ remove: () => {} }),
}));
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  View: children,
  ScrollView: children,
  Pressable,
  Modal: (props: { visible?: boolean; children?: ReactNode }) =>
    props.visible ? createElement(Fragment, null, props.children) : null,
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Alert: { alert: () => {} },
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ width: 393, height: 852 }),
}));
mock.module("react-native-safe-area-context", () => ({
  SafeAreaView: children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
mock.module("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) => ({ value }),
}));
mock.module("uniwind", () => ({
  useCSSVariable: () => [],
  withUniwind: (component: unknown) => component,
}));
mock.module("expo-router", () => ({
  router: {
    push: (to: unknown) => {
      pushed.push(to);
    },
    replace: (to: unknown) => {
      replaced.push(to);
    },
    dismiss: () => {},
  },
  Redirect: (props: { href: unknown }) => {
    useEffect(() => {
      replaced.push(props.href);
    }, [props.href]);
    return null;
  },
  useLocalSearchParams: () => params,
  // The screen's header, as the tab asked for it: its search field's handlers, to open the search.
  Stack: {
    Screen: (props: { options?: { headerSearchBarOptions?: SearchBar } }) => {
      if (props.options?.headerSearchBarOptions)
        searchBar = props.options.headerSearchBarOptions;
      return null;
    },
  },
  useIsFocused: () => true,
}));
mock.module("heroui-native/button", () => ({ Button: nothing }));
mock.module("../../app/conversation", () => ({ Conversation: nothing }));
mock.module("../../src/header", () => ({
  TabHeading: nothing,
  tabRoot: () => ({}),
  useTabRoot: (
    _route: string,
    actions: { label: string }[],
    chooser?: Chooser,
  ) => {
    bar = { actions, chooser };
    return {};
  },
}));
mock.module("../../src/hiding-header", () => ({ useTopRoom: () => 0 }));
mock.module("../../src/icons", () => iconFakes(nothing));
// A row, by its title: what the list drew.
mock.module("../../src/subthreads/row", () => ({
  SubthreadListRow: (props: { row: { title: string } }) => {
    const title = props.row.title;
    useEffect(() => {
      drawn.add(title);
      return () => {
        drawn.delete(title);
      };
    });
    return null;
  },
}));
mock.module("../../src/subthreads/parts", () => ({
  NoHits: nothing,
  SectionHeading: nothing,
  SortablePin: nothing,
  UndoToast: nothing,
}));
mock.module("../../src/components", () => ({
  BotOrb: nothing,
  ConversationRow: nothing,
  EmptyState: nothing,
  Icon: nothing,
  IconButton: nothing,
  LoadMore: nothing,
  Notice: nothing,
  Refresh: nothing,
  RowGlyph: nothing,
  SearchField: nothing,
  Text: nothing,
  Toggle: nothing,
  ListRow: nothing,
  Screen: children,
  closeSweptRow: () => {},
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  ScreenList: (props: {
    data: readonly unknown[];
    ListHeaderComponent?: ReactNode;
    renderItem: (info: { item: unknown; index: number }) => ReactNode;
  }) =>
    createElement(
      Fragment,
      null,
      props.ListHeaderComponent,
      ...props.data.map((item, index) =>
        createElement(
          Fragment,
          { key: index },
          props.renderItem({ item, index }),
        ),
      ),
    ),
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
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
const { queryClient } = await import("../../src/query-client");
const { default: Subthreads } = await import(
  "../../app/(tabs)/(conversations)/index"
);
const { default: BotSubthreads } = await import("../../app/bot-subthreads");
const { scopeBelongsTo, showSubthreadsFrom, subthreadScope } = await import(
  "../../src/subthreads/use-scope"
);

let close: (() => void) | undefined;
/** Sign in and open the Subthreads tab; `first` is a screen opened before it, at its own address. */
async function open(first?: () => ReactNode) {
  expect(await signIn()).toBe(true);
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
      first ? createElement(first) : null,
      createElement(Subthreads),
    ),
  );
  close = () => root.unmount();
}
const title = () => bar.chooser?.title;

beforeEach(() => {
  secure.clear();
  listedFor.length = 0;
  mainOpened.length = 0;
  pushed.length = 0;
  replaced.length = 0;
  params = {};
  mainUnread = true;
  withShared = false;
  sharedAsked.length = 0;
  searchedFor.length = 0;
  searchBar = undefined;
  bar = { actions: [] };
  // The choice outlives the tab while the app is open; each test starts from All Bots.
  showSubthreadsFrom(null);
});
afterEach(async () => {
  close?.();
  close = undefined;
  await authClient.signOut();
  queryClient.clear();
});
afterAll(() => {
  server.stop(true);
});

test("the title chooses one Bot's subthreads from the person's own order, and All Bots again", async () => {
  await open();
  await waitUntil(
    async () => title() === "All Bots" && drawn.size === 2,
    () => `All Bots with both subthreads: ${title()}, ${[...drawn]}`,
  );
  expect(listedFor.every((one) => one === "every")).toBe(true);
  expect(bar.actions.map((action) => action.label)).toEqual(["New subthread"]);

  // The title opens "Show subthreads from": All Bots (shown), then the Bots the person sees. A hidden Bot isn't one.
  bar.chooser?.onPress();
  await waitUntil(
    async () => buttons.has("All Bots") && buttons.has("Sales"),
    () => `the choices: ${[...buttons.keys()]}`,
  );
  expect(buttons.get("All Bots")?.selected).toBe(true);
  expect(buttons.has("Secret")).toBe(false);
  // In the person's own order, a group's Bots where the group stands, not the server's list order.
  const choices = ["All Bots", "Sales", "Growth Analyst"];
  expect([...buttons.keys()].filter((name) => choices.includes(name))).toEqual([
    "All Bots",
    "Growth Analyst",
    "Sales",
  ]);

  press("Sales");
  await waitUntil(
    async () => title() === "Sales" && drawn.size === 1,
    () => `Sales's subthreads: ${title()}, ${[...drawn]}`,
  );
  expect(listedFor).toContain("bot_sales");
  expect([...drawn]).toEqual(["Renewal pricing for Acme"]);
  // The sheet is put away, and New subthread leaves the bar: the Bot's own heads its list.
  expect(buttons.has("All Bots")).toBe(false);
  expect(bar.actions).toEqual([]);

  bar.chooser?.onPress();
  await waitUntil(
    async () => buttons.get("Sales")?.selected === true,
    () => "Sales ticked",
  );
  press("All Bots");
  await waitUntil(
    async () => title() === "All Bots" && drawn.size === 2,
    () => `All Bots again: ${title()}, ${[...drawn]}`,
  );
});

test("one Bot's list starts with Chat with {Bot}, its settings and New subthread, each opening its own place", async () => {
  // Sales's main chat has nothing new: no dot, nothing said beyond its name.
  mainUnread = false;
  await open();
  await waitUntil(
    async () => Boolean(bar.chooser),
    () => "the bar",
  );
  bar.chooser?.onPress();
  await waitUntil(
    async () => buttons.has("Sales"),
    () => "the choices",
  );
  press("Sales");
  await waitUntil(
    async () => buttons.has("Chat with Sales"),
    () => `the Bot's header: ${[...buttons.keys()]}`,
  );
  expect(buttons.get("Chat with Sales")?.hint).toBeUndefined();

  press("Chat with Sales");
  await waitUntil(
    async () => pushed.length === 1,
    () => `the main chat opened: ${JSON.stringify(pushed)}`,
  );
  expect(mainOpened).toEqual(["bot_sales"]);
  expect(pushed[0]).toEqual({
    pathname: "/conversation",
    params: { channelId: "main_bot_sales", agentId: "bot_sales" },
  });

  press("Sales settings");
  expect(pushed[1]).toEqual({
    pathname: "/bot",
    params: { botId: "bot_sales" },
  });

  press("New subthread");
  expect(pushed[2]).toEqual({
    pathname: "/new-subthread",
    params: { botId: "bot_sales" },
  });
});

test("a Bot's subthreads, opened at the old address, are the Subthreads tab showing that Bot, its main chat marked unread", async () => {
  // A link already sent: bot-subthreads, for Sales, opened before the Subthreads tab knows who is signed in.
  params = { botId: "bot_sales" };
  await open(BotSubthreads);
  await waitUntil(
    async () => title() === "Sales" && buttons.has("Chat with Sales"),
    () => `Sales's subthreads: ${title()}, ${[...buttons.keys()]}`,
  );
  // It goes to the Subthreads tab, in place of the old screen, rather than a list of its own.
  expect(replaced).toEqual(["/"]);
  expect(listedFor).toContain("bot_sales");
  // The main chat isn't a row; its news is a dot on Chat with Sales, said as "Unread".
  expect([...drawn]).toEqual(["Renewal pricing for Acme"]);
  expect(buttons.get("Chat with Sales")?.hint).toBe("Unread");
});

test("a shared conversation nobody has written in is called by who else is in it, and Search's Shared shows only the shared ones", async () => {
  // FOUND IN REAL USE: it read "New subthread", and the phone's search had no way to see the shared ones alone.
  withShared = true;
  const sharedTitle = "Jordan Rivera, Sales, and you";
  await open();
  await waitUntil(
    async () => drawn.size === 3,
    () => `every subthread: ${[...drawn]}`,
  );
  expect([...drawn].sort()).toEqual(
    [
      sharedTitle,
      "Renewal pricing for Acme",
      "Signups after the pricing launch",
    ].sort(),
  );

  // The search, opened, offers the design's Show only: Shared, then Archived.
  searchBar?.onFocus?.();
  await waitUntil(
    async () => buttons.has("Shared") && buttons.has("Archived"),
    () => `the search's choices: ${[...buttons.keys()]}`,
  );
  expect(
    [...buttons.keys()].filter(
      (name) => name === "Shared" || name === "Archived",
    ),
  ).toEqual(["Shared", "Archived"]);

  press("Shared");
  await waitUntil(
    async () => sharedAsked.includes(true) && drawn.size === 1,
    () => `only the shared ones: ${[...drawn]}`,
  );
  expect([...drawn]).toEqual([sharedTitle]);
});

test("a shared conversation nobody has written in is found by a member's name, called as its row is, as the web's search calls it", async () => {
  // FOUND IN REAL USE: the list called it "Jordan Rivera, Sales, and you", and searching "Jordan" didn't find it.
  withShared = true;
  const sharedTitle = "Jordan Rivera, Sales, and you";
  await open();
  await waitUntil(
    async () => drawn.has(sharedTitle),
    () => `its row: ${[...drawn]}`,
  );
  searchBar?.onFocus?.();
  searchBar?.onChangeText?.({ nativeEvent: { text: "jordan" } });
  await waitUntil(
    async () => searchedFor.includes("jordan") && drawn.size === 1,
    () => `found by "jordan": ${[...drawn]}`,
  );
  expect([...drawn]).toEqual([sharedTitle]);
});

test("a Bot chosen before the tab knew who is signed in stays; another person or organization starts from All Bots", () => {
  showSubthreadsFrom("bot_sales");
  scopeBelongsTo("ada org_work");
  expect(subthreadScope()).toBe("bot_sales");
  scopeBelongsTo("ada org_other");
  expect(subthreadScope()).toBeNull();
  showSubthreadsFrom("bot_growth");
  scopeBelongsTo("grace org_other");
  expect(subthreadScope()).toBeNull();
});
