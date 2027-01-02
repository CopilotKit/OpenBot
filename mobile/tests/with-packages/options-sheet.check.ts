/**
 * All subthread options' sheet on the phone (src/subthreads/options-list.tsx), drawn for real with the rows each kind of
 * conversation gets (src/main-chat/chat-menu.ts), as the design's phone sheet draws them (chatopts-phone): plain rows,
 * one rule between groups and nothing between the rows of a group, no card and no band; the last row, Delete or Leave,
 * in the design's orange `alert`, words and symbol, in light and in dark; and Delete naming what it deletes.
 *
 * SEEN ON THE PHONE (a headless iOS look at every kind's sheet): a bordered card with grey bands between groups, a
 * red last row, and "Delete subthread" for the owner of a group or a shared conversation, which then asked "Delete
 * group?".
 *
 *   cd mobile && bun test ./tests/with-packages/options-sheet.check.ts
 *
 * Only the phone's native parts are stood in for: each draws the element it is, with its role, its name for a screen
 * reader, its classes and its colour.
 */
import { expect, mock, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import appConfig from "../../app.config";

let scheme: "light" | "dark" = "light";

type Drawn = {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  role?: string;
  className?: string;
  style?: unknown;
  children?: ReactNode;
};
/** A style as React Native takes it (an object, or a list of them), as one object. */
const flat = (style: unknown): Record<string, unknown> =>
  Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
const drawnAs = (tag: string) => (props: Drawn) =>
  createElement(
    tag,
    {
      role: props.role ?? props.accessibilityRole,
      "aria-label": props.accessibilityLabel,
      className: props.className,
      style: props.style ? flat(props.style) : undefined,
    },
    props.children,
  );

mock.module("../../src/auth", () => ({
  serverUrl: "http://127.0.0.1:9",
  authClient: {
    useSession: () => ({ data: null }),
    getAccessToken: async () => null,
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
mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
mock.module("react-native", () => ({
  Platform: { OS: "ios", select: (from: { ios?: unknown }) => from.ios },
  Pressable: drawnAs("button"),
  Text: drawnAs("span"),
  View: drawnAs("div"),
  useColorScheme: () => scheme,
}));
// The scheme's own colours, as the phone's stylesheet gives them: named here, so a test can tell which was drawn.
mock.module("uniwind", () => ({
  useCSSVariable: (name: string) => `scheme(${name})`,
  useResolveClassNames: () => ({}),
}));
mock.module("expo-symbols", () => ({
  SymbolView: (props: { name: string; tintColor?: string }) =>
    createElement("i", {
      "data-symbol": props.name,
      "data-tint": props.tintColor,
    }),
}));
const { Text } = await import("../../src/components/text");
mock.module("../../src/components", () => ({ Text }));

const { QueryClientProvider } = await import("@tanstack/react-query");
const { queryClient } = await import("../../src/query-client");
const { REDESIGN_OFF } = await import("../../src/redesign");
const { RedesignPreview } = await import("../../src/use-redesign");
const { REDESIGN_PALETTE } = await import("../../src/redesign-palette");
const { barMenuKind, chatMenuLabel, chatMenuRows } = await import(
  "../../src/main-chat/chat-menu"
);
const { opensAs } = await import("../../src/shared-conversation/offered");
const { OptionsList } = await import("../../src/subthreads/options-list");

type Conversation = {
  botIds: string[];
  shared?: boolean;
  main?: boolean;
  originConversationId?: string | null;
};
/** The sheet for one conversation, its rows made as app/subthread-options.tsx makes them. */
function sheet(
  conversation: Conversation,
  owner: boolean,
  { redesign = true } = {},
) {
  const kind = barMenuKind(conversation as Parameters<typeof barMenuKind>[0]);
  const opens = opensAs(conversation, true);
  const group = opens !== "one";
  const label = chatMenuLabel(kind);
  const rows = chatMenuRows({
    kind,
    botName: "Ledger",
    addPeople: !group,
    files: true,
    group,
    shared: opens === "shared",
    // What the sheet's own rows know of it (src/subthreads/use-subthread-menu.ts).
    subthread: {
      main: conversation.main,
      shared: conversation.shared,
      owner,
      pinned: false,
      archived: false,
      botChange: true,
      botCount: conversation.botIds.length,
      task: false,
      botDrives: false,
      routine: false,
      archive: true,
      group: conversation.shared === true || conversation.botIds.length > 1,
    },
  });
  const list = createElement(OptionsList, { label, rows, onPress: () => {} });
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      redesign
        ? createElement(
            RedesignPreview,
            { offer: { ...REDESIGN_OFF, on: true } },
            list,
          )
        : list,
    ),
  );
  return { html, label, rows };
}

/** What the sheet draws, in order: each row by name, and each rule; anything else drawn between them, as itself. */
function drawn(html: string): string[] {
  return [
    ...html.matchAll(
      /<button role="button" aria-label="([^"]*)"|<div role="separator"|<div[^>]*>/g,
    ),
  ]
    .slice(1) // the list itself
    .map((match) =>
      match[1] !== undefined
        ? match[1]
        : match[0].startsWith('<div role="separator"')
          ? "---"
          : `other: ${match[0]}`,
    );
}

/** The rows' names with a rule wherever the group changes: the design's sheet. */
function expected(rows: readonly { title: string; group?: number }[]) {
  const out: string[] = [];
  rows.forEach((row, index) => {
    if (index > 0 && row.group !== rows[index - 1]?.group) out.push("---");
    out.push(row.title);
  });
  return out;
}

const SUBTHREAD = {
  botIds: ["bot_ledger"],
  originConversationId: "main_ledger",
};
const SHARED_SUBTHREAD = { ...SUBTHREAD, shared: true };
const GROUP = { botIds: ["bot_ledger", "bot_atlas"] };
const OLDER = { botIds: ["bot_ledger"] };
const MAIN = { botIds: ["bot_ledger"], main: true };

test("every kind's sheet is plain rows with one rule between groups: no card, no band, no line between rows", () => {
  for (const [conversation, owner] of [
    [MAIN, true],
    [SUBTHREAD, true],
    [SHARED_SUBTHREAD, true],
    [GROUP, true],
    [GROUP, false],
    [OLDER, true],
  ] as const) {
    const { html, label, rows } = sheet(conversation, owner);
    // The list is named for a screen reader, and draws no edge, fill or corner of its own: it is the sheet.
    const list = html.match(/^<div[^>]*>/)?.[0] ?? "";
    expect(list).toContain(`aria-label="${label}"`);
    expect(list).not.toMatch(/class="[^"]*(border|bg-|rounded)/);
    // Rows and rules only, a rule exactly where a group starts.
    expect(drawn(html)).toEqual(expected(rows));
    expect(drawn(html)).toContain("---");
  }
});

test("Delete and Leave are the design's orange alert, words and symbol, in light and dark; the other rows aren't", () => {
  for (const mode of ["light", "dark"] as const) {
    scheme = mode;
    const alert = REDESIGN_PALETTE[mode].alert;
    for (const owner of [true, false]) {
      const { html, rows } = sheet(GROUP, owner);
      const last = rows.at(-1);
      expect(last?.destructive).toBe(true);
      const row = html.match(
        new RegExp(
          `<button role="button" aria-label="${last?.title}"[^>]*>(.*?)</button>`,
        ),
      )?.[1];
      expect(row).toContain(`data-tint="${alert}"`);
      expect(row).toMatch(new RegExp(`<span[^>]*style="[^"]*color:${alert}`));
      // Only the destructive row is coloured; the rest are the text's own colour.
      expect(html.split(alert).length - 1).toBe(2);
      expect(html).not.toContain("scheme(--color-danger)");
    }
  }
  scheme = "light";
  // Outside the new design the alert reads as the scheme's destructive, as on the web app.
  const { html } = sheet(GROUP, true, { redesign: false });
  expect(html).toContain('data-tint="scheme(--color-danger)"');
  expect(html).toMatch(/<span[^>]*class="[^"]*text-danger/);
});

test("Delete names what it deletes: a group or a shared conversation is a group, a subthread a subthread", () => {
  const last = (conversation: Conversation, owner: boolean) =>
    sheet(conversation, owner).rows.at(-1)?.title;
  expect(last(GROUP, true)).toBe("Delete group");
  expect(last(SHARED_SUBTHREAD, true)).toBe("Delete group");
  expect(last(SUBTHREAD, true)).toBe("Delete subthread");
  expect(last(OLDER, true)).toBe("Delete subthread");
  expect(last(GROUP, false)).toBe("Leave group");
  // The owner of a shared one has Leave group beside Delete, as the web app's group options (conversationEndings).
  expect(
    sheet(SHARED_SUBTHREAD, true)
      .rows.slice(-2)
      .map((row) => row.title),
  ).toEqual(["Leave group", "Delete group"]);
});
