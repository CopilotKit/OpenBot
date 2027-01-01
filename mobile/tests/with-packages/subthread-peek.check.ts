/**
 * Holding a subthread's row on iOS, in the new design: the system's context menu with the row's preview above it
 * (src/subthreads/peek-menu.tsx), driven for real through the row (src/subthreads/row.tsx) and its preview card
 * (src/subthreads/peek-card.tsx). The menu under the preview is the row's own, the one its options button opens: the
 * same items in the same order, each doing the same thing, so whatever the row's menu gains appears here too.
 *
 *   cd mobile && bun test ./tests/with-packages/subthread-peek.check.ts
 *
 * Only the native parts are stood in for: @expo/ui's SwiftUI views (which here record what they were given) and its
 * menu, and the components, which draw nothing and say what text they hold.
 */
import { afterEach, expect, mock, test } from "bun:test";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { iconFakes } from "./icon-fakes";

type Item = { label: string; onPress?: () => void };
/** What each SwiftUI menu drew: its slot, then its items in order. */
let contextItems: Item[] = [];
let previewShown = false;
/** What the row's options button offers (the community MenuView tapped open), by title. */
let optionsMenu: { title: string; id?: string; subactions?: unknown[] }[][] =
  [];
let optionsPick: ((event: { nativeEvent: { event: string } }) => void)[] = [];
/** The words the preview card drew. */
const words: string[] = [];

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);

/** Flatten the SwiftUI items the menu was given, sections and all, in order. */
function collect(node: ReactNode, into: Item[]) {
  if (Array.isArray(node)) {
    for (const each of node) collect(each, into);
    return;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const props = node.props as {
    label?: string;
    onPress?: () => void;
    children?: ReactNode;
  };
  if (typeof props.label === "string" && props.onPress)
    into.push({ label: props.label, onPress: props.onPress });
  collect(props.children, into);
}

const Slot = (name: string) => (props: { children?: ReactNode }) => {
  if (name === "items") collect(props.children, contextItems);
  if (name === "preview") previewShown = true;
  return name === "items"
    ? null
    : createElement(Fragment, null, props.children);
};
const ContextMenu = Object.assign(children, {
  Trigger: Slot("trigger"),
  Preview: Slot("preview"),
  Items: Slot("items"),
});

mock.module("@expo/ui/swift-ui", () => ({
  Host: children,
  ContextMenu,
  RNHostView: children,
  Section: children,
  Menu: children,
  Button: nothing,
  Toggle: nothing,
}));
mock.module("@expo/ui/swift-ui/modifiers", () => ({
  disabled: (on: boolean) => ({ disabled: on }),
}));
mock.module("@expo/ui/community/menu", () => ({
  default: (props: {
    actions: { title: string; id?: string }[];
    shouldOpenOnLongPress?: boolean;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => {
    if (!props.shouldOpenOnLongPress) {
      optionsMenu.push(props.actions);
      optionsPick.push(props.onPressAction);
    }
    return createElement(Fragment, null, props.children);
  },
}));
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  View: children,
  Pressable: children,
  useWindowDimensions: () => ({ width: 393, height: 852 }),
}));
const Text = (props: { children?: ReactNode }) => {
  const text = typeof props.children === "string" ? props.children : "";
  useEffect(() => {
    if (text) words.push(text);
  }, [text]);
  return null;
};
mock.module("../../src/components", () => ({
  BotOrb: nothing,
  Icon: nothing,
  SweepRow: children,
  Text,
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
}));
mock.module("../../src/components/mention-count", () => ({
  MentionCount: nothing,
  mentionsLabel: () => "",
}));
mock.module("../../src/icons", () => iconFakes(nothing));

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
const { SubthreadListRow } = await import("../../src/subthreads/row");
const { SubthreadPeek } = await import("../../src/subthreads/peek-card");
const { subthreadPeek } = await import("../../src/subthreads/peek");
const { listRow } = await import("../../src/subthreads/sections");

const conversation = {
  id: "s1",
  name: "Renewal pricing",
  botIds: ["sales"],
  threadId: "t-s1",
  active: true,
  lastMessageAt: "2026-12-31T14:00:00.000Z",
  summary: "Renewal pricing for Acme",
  opening: null,
  lastMessage: "Option B saves the most if seats stay flat.",
  lastMessageBotId: "sales",
  createdAt: "2026-12-31T09:00:00.000Z",
  pinned: true,
  lastReadAt: null,
  canRename: true,
  task: false,
  work: [],
  main: false,
  driver: "person",
} as unknown as Parameters<typeof listRow>[0];

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
  contextItems = [];
  previewShown = false;
  optionsMenu = [];
  optionsPick = [];
  words.length = 0;
});

async function hold() {
  const picked: string[] = [];
  const row = listRow(conversation, { attention: "input", later: false });
  const actions = {
    open: () => picked.push("open"),
    togglePin: () => picked.push("pin"),
    options: () => picked.push("options"),
    archive: () => picked.push("archive"),
    shift: (_row: unknown, delta: number) =>
      picked.push(delta < 0 ? "up" : "down"),
  };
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
      createElement(SubthreadListRow, {
        row,
        group: "pinned",
        index: 1,
        pins: 3,
        canMove: true,
        unread: false,
        working: false,
        actions,
        peek: createElement(SubthreadPeek, {
          peek: subthreadPeek(conversation, row.title, "input"),
          bot: { name: "Sales", avatarSeed: "sales", finish: null },
        }),
      }),
    );
  });
  close = () => act(() => root.unmount());
  return picked;
}

/** The titles of a community menu's actions, sections opened, in order. */
function titles(
  actions: { title: string; subactions?: unknown[] }[],
): string[] {
  return actions.flatMap((action) =>
    action.subactions
      ? titles(action.subactions as { title: string }[])
      : [action.title],
  );
}

test("holding a row shows its Bot, what it waits on, its title and last message above the menu", async () => {
  await hold();
  expect(previewShown).toBe(true);
  expect(words).toContain("Sales");
  expect(words).toContain("Needs a reply");
  expect(words).toContain("Renewal pricing for Acme");
  expect(words).toContain("Option B saves the most if seats stay flat.");
});

test("the menu under the preview is the row's own: the options button's items, in order, each doing the same", async () => {
  const picked = await hold();
  const options = optionsMenu[0];
  if (!options) throw new Error("no options menu");
  expect(contextItems.map((item) => item.label)).toEqual(titles(options));
  expect(contextItems.map((item) => item.label)).toEqual([
    "Open subthread",
    "Unpin",
    "Move up",
    "Move down",
    "All subthread options",
    "Archive",
  ]);
  for (const item of contextItems) item.onPress?.();
  expect(picked).toEqual(["open", "pin", "up", "down", "options", "archive"]);
});
