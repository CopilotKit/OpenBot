/**
 * No swipe on a check-in starts work, in either design: a check-in row (SwipeItemRow in src/check-ins.tsx, on
 * Approvals and a Bot's Proactivity) drawn for real, with the phone's one query cache and the generated client against
 * a stand-in OpenBot that offers the new design or doesn't and records every request that reaches it. One item is
 * swiped right and left the way the swipe library reports a swipe; another is started from the screen reader's action
 * on its card, and a third from its Work on it button. Only the two that were asked for reach Work on it; the swiped one
 * is only hidden, with the list's Undo.
 *
 * Only the phone is stood in for: the swipe library (it needs a phone's gesture system; the stand-in keeps its contract:
 * a swipe to the right opens the card's left side, and only where the card drew one), the views and buttons (they say
 * what is on the card), the glyphs, the orbs and the router.
 *
 *   cd mobile && bun test ./tests/with-packages/check-in-swipe.check.ts
 */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
} from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";

/** Whether the stand-in OpenBot offers the new design. */
let offered = false;
/** Every request that reached the stand-in, by method and path. */
const seen: string[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    seen.push(`${request.method} ${pathname}`);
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
      return Response.json({ redesign: offered });
    const work = /\/check-in-items\/([^/]+)\/work-on$/.exec(pathname);
    if (work && request.method === "POST")
      // Started, with nowhere to open: the row stays where it is.
      return Response.json({
        checkInItem: { ...item(work[1] as string), status: "started" },
        conversation: null,
        task: null,
      });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

function item(id: string) {
  return {
    id,
    botId: "ada",
    checkInId: "ck_1",
    title: `Reply to Acme (${id})`,
    detail: "",
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    status: "open",
    pingId: null,
    deliveredAt: null,
    startedAt: null,
    createdAt: "2026-12-31T14:00:00.000Z",
    updatedAt: "2026-12-31T14:00:00.000Z",
  };
}

/** What the card offers a screen reader, and what the swipe library was handed, per drawn card. */
type ReaderActions = {
  actions: { name: string; label?: string }[];
  onAccessibilityAction: (event: {
    nativeEvent: { actionName: string };
  }) => void;
};
type SwipeProps = {
  enabled?: boolean;
  renderLeftActions?: (progress: unknown, translation: unknown) => ReactNode;
  renderRightActions?: (progress: unknown, translation: unknown) => ReactNode;
  onSwipeableOpen?: (direction: string) => void;
  children?: ReactNode;
};
/** Each drawn card's parts, by the item it shows: its buttons by their names, as last drawn. */
const cards = new Map<
  string,
  {
    reader?: ReaderActions;
    swipe?: SwipeProps;
    buttons: Map<string, ButtonProps>;
  }
>();
type ButtonProps = {
  children?: ReactNode;
  onPress?: () => void;
  isDisabled?: boolean;
};
/** The item the card being drawn shows: the test's own wrapper around each row says. */
const Drawing = createContext("");
function useCard() {
  const id = useContext(Drawing);
  const found = cards.get(id) ?? { buttons: new Map() };
  cards.set(id, found);
  return found;
}

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    useSession: () => ({ data: { user: { id: "ada", name: "Ada" } } }),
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
mock.module("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItem: () => null,
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
mock.module("expo-router", () => ({ router: { push: () => {} } }));
// A view says what it offers a screen reader; the rest of it draws nothing.
mock.module("react-native", () => ({
  View: (
    props: {
      accessibilityActions?: ReaderActions["actions"];
      onAccessibilityAction?: ReaderActions["onAccessibilityAction"];
    } & { children?: ReactNode },
  ) => {
    const card = useCard();
    if (props.accessibilityActions && props.onAccessibilityAction)
      card.reader = {
        actions: props.accessibilityActions,
        onAccessibilityAction: props.onAccessibilityAction,
      };
    return createElement(Fragment, null, props.children);
  },
  Pressable: children,
  Linking: { openURL: async () => {} },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
mock.module("heroui-native/button", () => ({
  Button: Object.assign(
    (props: ButtonProps) => {
      const card = useCard();
      if (typeof props.children === "string")
        card.buttons.set(props.children, props);
      return null;
    },
    { Label: nothing },
  ),
}));
// The swipe library, by its contract: it hands the card's sides and its open callback to the gesture system.
mock.module("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: (props: SwipeProps) => {
    useCard().swipe = props;
    return createElement(Fragment, null, props.children);
  },
}));
mock.module("react-native-reanimated", () => ({
  default: { View: children },
  useAnimatedStyle: () => ({}),
}));
mock.module("uniwind", () => ({
  useCSSVariable: () => "#ffffff",
  useUniwind: () => ({ theme: "light" }),
}));
mock.module("../../src/components/icon", () => ({ Icon: nothing }));
mock.module("../../src/components/text", () => ({ Text: nothing }));
const glyphs = [
  ...(
    await Bun.file(new URL("../../src/icons.ts", import.meta.url)).text()
  ).matchAll(/default as (Icon\w+)/g),
].map((match) => match[1] as string);
mock.module("../../src/icons", () =>
  Object.fromEntries(glyphs.map((name) => [name, nothing])),
);
// The card itself is the app's own; only what it draws with is stood in for.
const { SwipeCard } = await import("../../src/components/swipe-card");
const { cn } = await import("../../src/components/cn");
mock.module("../../src/components", () => ({
  BotOrb: nothing,
  Card: children,
  cn,
  Icon: nothing,
  Notice: nothing,
  SwipeCard,
  Text: nothing,
}));
mock.module("../../src/gallery/frame", () => ({ Badge: nothing }));

const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { SwipeItemRow } = await import("../../src/check-ins");
const { useRedesign } = await import("../../src/use-redesign");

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

const SOON = { within: 3_000 };

/** Which design the rows were drawn in, once the stand-in has said. */
let drawnIn: boolean | undefined;
function Design() {
  const on = useRedesign(true).on;
  useEffect(() => {
    drawnIn = on;
  });
  return null;
}
/** One row, with the item it shows named to what it draws. */
function Row(props: { id: string; onHide: () => void }) {
  return createElement(
    Drawing.Provider,
    { value: props.id },
    createElement(SwipeItemRow, {
      item: item(props.id) as never,
      botName: "Ada",
      onHide: props.onHide,
    }),
  );
}

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
  cards.clear();
  seen.length = 0;
  drawnIn = undefined;
});
afterAll(() => {
  server.stop(true);
});

const workedOn = () =>
  seen
    .filter((one) => one.startsWith("POST ") && one.endsWith("/work-on"))
    .map((one) => /check-in-items\/([^/]+)\//.exec(one)?.[1]);

async function swipeNothingStarts(design: boolean) {
  offered = design;
  setSignedInPerson("ada");
  const hidden: string[] = [];
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Element);
  const rows = ["ci_swiped", "ci_reader", "ci_button"].map((id) =>
    createElement(Row, { key: id, id, onHide: () => hidden.push(id) }),
  );
  root.render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Design),
      ...rows,
    ),
  );
  close = () => root.unmount();
  await waitUntil(
    async () =>
      drawnIn === design &&
      Boolean(cards.get("ci_button")?.buttons.has("Work on it")),
    () => `the rows in the ${design ? "new" : "old"} design`,
    SOON,
  );

  // Swiped to the right past the point it commits, then to the left: as the library reports them.
  const swiped = cards.get("ci_swiped");
  const swipe = swiped?.swipe;
  expect(swipe).toBeDefined();
  const right = { value: 200 };
  const left = { value: -200 };
  if (swipe?.enabled !== false && swipe?.renderLeftActions) {
    swipe.renderLeftActions({ value: 1 }, right);
    swipe.onSwipeableOpen?.("right");
  }
  if (swipe?.enabled !== false && swipe?.renderRightActions) {
    swipe.renderRightActions({ value: 1 }, left);
    swipe.onSwipeableOpen?.("left");
  }
  // Let anything the swipes started go out before the asked-for starts do.
  await new Promise((resolve) => setTimeout(resolve, 0));

  // The screen reader's Work on it, on its card.
  const reader = cards.get("ci_reader")?.reader;
  const work = reader?.actions.find((action) => action.label === "Work on it");
  expect(work).toBeDefined();
  reader?.onAccessibilityAction({
    nativeEvent: { actionName: work?.name ?? "" },
  });
  // The Work on it button, pressed.
  const button = cards.get("ci_button")?.buttons.get("Work on it");
  expect(button?.isDisabled).toBeFalsy();
  button?.onPress?.();

  await waitUntil(
    async () =>
      workedOn().includes("ci_reader") && workedOn().includes("ci_button"),
    () => `both asked-for starts, where the server saw ${JSON.stringify(seen)}`,
    SOON,
  );
  // The swipe left hid it, with the list's Undo; no swipe started it.
  expect(hidden).toEqual(["ci_swiped"]);
  expect(workedOn().sort()).toEqual(["ci_button", "ci_reader"]);
}

test("without the new design, a swipe on a check-in sends nothing to Work on it", async () => {
  await swipeNothingStarts(false);
});

test("in the new design, a swipe on a check-in sends nothing to Work on it", async () => {
  await swipeNothingStarts(true);
});
