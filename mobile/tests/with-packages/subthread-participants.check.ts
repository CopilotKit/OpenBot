/**
 * A subthread's Participants on the phone, driven for real: Subthread options' row (src/main-chat/chat-menu.ts and
 * run-chat-row.ts), the sheet (app/participants.tsx) and the message box's tags it hands a Bot to
 * (src/main-chat/use-main-chat.tsx), with the generated client and the phone's query cache, against a stand-in OpenBot
 * that records what reaches it. The web app's panel does the same (app/tests/subthread-participants.test.tsx), by
 * the one rule both read (shared/participants.ts).
 *
 *   cd mobile && bun test ./tests/with-packages/subthread-participants.check.ts
 *
 * Only the phone is stood in for: its sign-in, its modules, and the components it draws, which here draw nothing and
 * say which buttons are on the screen, by their names for a screen reader.
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

const bot = (id: string, name: string, hidden = false) => ({
  id,
  name,
  avatarSeed: id,
  finish: null,
  hidden,
  pinned: false,
  mine: true,
  createdAt: "2026-12-01T09:00:00.000Z",
  lastConversationAt: null,
});
/** The person's Bots. bot_gone, in the subthread, is no longer one of them; Secret is one they hid. */
const BOTS = [
  bot("bot_ledger", "Ledger"),
  bot("bot_atlas", "Atlas"),
  bot("bot_secret", "Secret", true),
];
/** The subthread, as getConversation sends it: Ledger leads it, and a Bot the person can't use is in it. */
let driver: "person" | "bot" = "person";
const subthread = () => ({
  id: "sub_1",
  name: "Close the quarter",
  botIds: ["bot_ledger", "bot_gone"],
  threadId: "t_sub_1",
  active: true,
  lastMessageAt: "2026-12-31T10:00:00.000Z",
  summary: "Close the quarter",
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
  originConversationId: "main_ledger",
  driver,
  tookOver: false,
  run: 4,
});

/** The writes that reached the server: method, path and body. */
const writes: { method: string; path: string; body: unknown }[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== "GET") {
      const body = await request.json().catch(() => null);
      writes.push({ method: request.method, path: pathname, body });
      if (pathname.endsWith("/conversations/sub_1/take-over"))
        return Response.json({
          conversationId: "sub_1",
          driver: "person",
          tookOver: true,
          run: 5,
        });
      return Response.json({ detail: "Not found." }, { status: 404 });
    }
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
        personalOrder: false,
        requests: false,
        inbox: false,
      });
    if (pathname.endsWith("/bots"))
      return Response.json({ bots: BOTS, nextCursor: null });
    if (pathname.endsWith("/conversations/sub_1"))
      return Response.json({ conversation: subthread() });
    if (pathname.endsWith("/tasks"))
      return Response.json({ tasks: [], nextCursor: null });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** Where the app went: each router.push, and how many sheets it closed. */
const pushed: unknown[] = [];
let closed = 0;
/** The screen's focus effects, so a test can bring it back to the front as closing a sheet does. */
const focused = new Set<() => void>();
const refocus = () => {
  for (const effect of focused) effect();
};
/** The buttons on the screen, by their names for a screen reader. */
const buttons = new Map<string, { onPress?: () => void; hint?: string }>();
/** The platform's menu on the screen, as Mention a Bot drew it. */
let menu:
  | {
      actions: { id: string; title: string }[];
      onPressAction: (event: { nativeEvent: { event: string } }) => void;
    }
  | undefined;

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
/** A button: on the screen while it is drawn, under its name. */
function Button(props: {
  accessible?: boolean;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  onPress?: () => void;
  children?: ReactNode;
}) {
  const label =
    props.accessibilityRole === "button" ? props.accessibilityLabel : undefined;
  useEffect(() => {
    if (!label) return;
    buttons.set(label, {
      onPress: props.onPress,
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
  if (!button?.onPress) throw new Error(`no "${label}" to press`);
  button.onPress();
};

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    useSession: () => ({ data: { user: { id: "ada" } } }),
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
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
// The phone's native modules, which need a phone: stood in for, as the other checks do.
mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
mock.module("expo-web-browser", () => ({
  openAuthSessionAsync: async () => ({ type: "cancel" }),
}));
mock.module("expo-device", () => ({ isDevice: true }));
mock.module("expo-file-system", () => ({ File: class {} }));
mock.module("expo-notifications", () => ({
  getPermissionsAsync: async () => ({ status: "denied" }),
  requestPermissionsAsync: async () => ({ status: "denied" }),
  addPushTokenListener: () => ({ remove: () => {} }),
  addNotificationReceivedListener: () => ({ remove: () => {} }),
}));
mock.module("expo-symbols", () => ({ SymbolView: nothing }));
mock.module("react-native-svg", () => ({
  default: nothing,
  Defs: nothing,
  LinearGradient: nothing,
  Rect: nothing,
  Stop: nothing,
}));
mock.module("react-native-safe-area-context", () => ({
  SafeAreaView: children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
mock.module("react-native-reanimated", () => ({
  default: { View: children },
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: () => ({}),
  withTiming: (value: unknown) => value,
}));
mock.module("react-native-keyboard-controller", () => ({
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }),
}));
mock.module("react-native-gesture-handler", () => ({
  GestureDetector: children,
  usePanGesture: () => ({}),
}));
mock.module("heroui-native/button", () => ({ Button: nothing }));
mock.module("uniwind", () => ({
  useCSSVariable: () => [],
  useResolveClassNames: () => ({}),
  withUniwind: (component: unknown) => component,
}));
mock.module("@expo/ui/swift-ui", () => ({
  Button: nothing,
  ContextMenu: nothing,
  Host: children,
  Menu: nothing,
  RNHostView: children,
  Section: children,
  Toggle: nothing,
}));
mock.module("@expo/ui/swift-ui/modifiers", () => ({ disabled: () => ({}) }));
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  View: Button,
  ScrollView: children,
  Pressable: Button,
  Modal: nothing,
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Alert: { alert: () => {} },
  Linking: { openURL: async () => {} },
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ width: 393, height: 852 }),
}));
mock.module("@expo/ui/community/menu", () => ({
  default: (props: NonNullable<typeof menu> & { children?: ReactNode }) => {
    useEffect(() => {
      menu = props;
      return () => {
        menu = undefined;
      };
    });
    return createElement(Fragment, null, props.children);
  },
}));
let params: Record<string, string> = {};
mock.module("expo-router", () => ({
  router: {
    push: (to: unknown) => {
      pushed.push(to);
    },
    back: () => {
      closed += 1;
    },
    dismiss: () => {},
    dismissTo: () => {},
    navigate: () => {},
  },
  useLocalSearchParams: () => params,
  useFocusEffect: (effect: () => void) => {
    useEffect(() => {
      focused.add(effect);
      effect();
      return () => {
        focused.delete(effect);
      };
    }, [effect]);
  },
}));
mock.module("../../src/icons", () => iconFakes(nothing));
mock.module("../../src/components", () => ({
  AccessLost: nothing,
  BotOrb: nothing,
  Icon: nothing,
  Notice: (props: { message?: string }) => {
    notice = props.message ?? "";
    return null;
  },
  PrimaryButton: nothing,
  ScrollScreen: children,
  SearchField: nothing,
  SheetTitle: nothing,
  Text: nothing,
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
}));
mock.module("../../src/components/bot-orb", () => ({ BotOrb: nothing }));
// What the main chat draws around its box: not under test here.
mock.module("../../src/main-chat/driver-bar", () => ({ DriverBar: nothing }));
mock.module("../../src/main-chat/heading", () => ({
  BackToBot: nothing,
  ChatMenu: nothing,
  MainChatTitle: nothing,
  SubthreadTitle: nothing,
}));
mock.module("../../src/main-chat/scope-line", () => ({ ScopeLine: nothing }));
mock.module("../../src/main-chat/paint", () => ({
  useChatPaint: () => undefined,
}));
let notice = "";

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
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { queries } = await import("../../src/queries");
const { useLoad } = await import("../../src/use-load");
const { useMainChat } = await import("../../src/main-chat/use-main-chat");
const { chatMenuRows } = await import("../../src/main-chat/chat-menu");
const { runChatRow } = await import("../../src/main-chat/run-chat-row");
const { default: Participants } = await import("../../app/participants");

type Tags = ReturnType<typeof useMainChat>;
/** The subthread's screen, as the message box reads it: its tags and what Send will do. */
let box: Tags | undefined;
function SubthreadScreen() {
  const conversation = useLoad(queries.conversation("sub_1"), true).data
    ?.conversation;
  const bots = useLoad(queries.bots(), true).data;
  box = useMainChat({
    look: true,
    mainChats: true,
    channelId: "sub_1",
    conversation,
    bots,
    pickable: bots,
    messages: [],
    shown: (_id, name) => ({ name, checks: false }),
    waiting: { kind: "none" },
    unsent: false,
  });
  return null;
}

let close: (() => void) | undefined;
function open() {
  setSignedInPerson("ada");
  params = { channelId: "sub_1" };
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
      createElement(SubthreadScreen),
      createElement(Participants),
    ),
  );
  close = () => root.unmount();
}

beforeEach(() => {
  driver = "person";
  writes.length = 0;
  pushed.length = 0;
  closed = 0;
  notice = "";
  box = undefined;
});
afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
});
afterAll(() => {
  server.stop(true);
});

test("Subthread options has Participants after Back, and it opens the subthread's sheet", () => {
  const rows = chatMenuRows({
    kind: "subthread",
    botName: "Ledger",
    addPeople: false,
  });
  expect(rows.map((row) => row.id).slice(0, 2)).toEqual([
    "back-to-bot",
    "participants",
  ]);
  expect(rows[1]?.title).toBe("Participants");
  // Never in a Bot's main chat: Participants is a subthread's.
  expect(
    chatMenuRows({ kind: "main", botName: "Ledger", addPeople: false }).map(
      (row) => row.id,
    ),
  ).not.toContain("participants");
  runChatRow("participants", {
    conversation: subthread() as never,
    leadId: "bot_ledger",
    runOwn: () => {},
    appUrl: undefined,
    organizationId: undefined,
  });
  expect(pushed).toEqual([
    { pathname: "/participants", params: { channelId: "sub_1" } },
  ]);
});

test("where the person drives, a Bot's row and Mention a Bot each tag a Bot in the box, and Send adds the new one here", async () => {
  open();
  await waitUntil(
    // Mention a Bot waits for the person's own order of their Bots, as the box's @ does.
    async () =>
      buttons.has("Ledger") && buttons.has("Mention a Bot") && box?.on === true,
    () => `the sheet: ${[...buttons.keys()]}`,
  );
  // Each Bot in it the person can use, to mention there. One they can't use is never offered.
  expect(buttons.get("Ledger")?.hint).toBe("Mention in this subthread");
  expect(buttons.has("bot_gone")).toBe(false);
  expect(buttons.has("Bot")).toBe(false);
  expect(buttons.has("Take over")).toBe(false);
  // Mention a Bot: the person's other Bots, as the box's @ offers them. Not one already listed, not a hidden one.
  expect(buttons.get("Mention a Bot")?.hint).toBe(
    "Only this subthread is shared.",
  );
  expect(menu?.actions.map((action) => action.id)).toEqual(["bot_atlas"]);

  press("Ledger");
  expect(closed).toBe(1);
  refocus();
  await waitUntil(
    async () => box?.tags?.tagged.length === 1,
    () => `Ledger tagged: ${JSON.stringify(box?.tags?.tagged)}`,
  );
  expect(box?.tags?.tagged.map((one) => one.id)).toEqual(["bot_ledger"]);
  expect(box?.scope).toEqual({ action: "message", botIds: ["bot_ledger"] });

  menu?.onPressAction({ nativeEvent: { event: "bot_atlas" } });
  expect(closed).toBe(2);
  refocus();
  await waitUntil(
    async () => box?.tags?.tagged.length === 2,
    () => `Atlas tagged: ${JSON.stringify(box?.tags?.tagged)}`,
  );
  // Send adds Atlas to this subthread, and no other conversation.
  expect(box?.scope).toEqual({
    action: "add",
    botIds: ["bot_ledger", "bot_atlas"],
  });
  // Taken once: coming back again tags nothing twice.
  refocus();
  expect(box?.tags?.tagged.map((one) => one.id)).toEqual([
    "bot_ledger",
    "bot_atlas",
  ]);
  expect(writes).toEqual([]);
});

test("where its Bot drives, the rows say who leads it, and Take over takes it at the run read, keeping everything", async () => {
  driver = "bot";
  open();
  await waitUntil(
    async () => buttons.has("Ledger") && buttons.has("Take over"),
    () => `the sheet: ${[...buttons.keys()]}`,
  );
  expect(buttons.get("Ledger")?.hint).toBe("Leading this subthread");
  expect(buttons.get("Take over")?.hint).toBe(
    "Keep all messages, files and Bots.",
  );
  expect(buttons.has("Mention a Bot")).toBe(false);
  expect(menu).toBeUndefined();

  press("Take over");
  await waitUntil(
    async () => closed === 1,
    () => `taken over: ${JSON.stringify(writes)} ${notice}`,
  );
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/v2/organizations/org_work/conversations/sub_1/take-over",
      body: { expectedRun: 4 },
    },
  ]);
});
