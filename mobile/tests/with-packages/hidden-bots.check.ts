/**
 * A Bot the person hid comes back from the foot of the Bots tab (src/personal-order/hidden-bots.tsx): the folded Hidden
 * section lists the Bots listBots gives with hidden=true, Show puts one back through unhideBot (the operation the Bot's
 * own page and the web app use), and every list of the person's Bots is read again, so it leaves the section and joins
 * the list above. Driven for real: the generated client, the phone's one query cache, the section's own hook and
 * buttons, against a stand-in OpenBot that keeps who hid what and records what reaches it.
 *
 * FOUND IN THE SWEEP (2026-12-31): the new design's Bots tab left hidden Bots out and offered no way back from it; the
 * only way was a switch on each Bot's own page, which a hidden Bot's person could no longer reach from the tab.
 *
 *   cd mobile && bun test ./tests/with-packages/hidden-bots.check.ts
 */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createElement,
  Fragment,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

type StandInBot = {
  id: string;
  name: string;
  hidden: boolean;
};

let bots: StandInBot[] = [];
/** What reached the stand-in, as `METHOD path?query`. */
const seen: string[] = [];
/** Whether the stand-in refuses Show. */
let refuses = false;

const answer = (bot: StandInBot) => ({
  id: bot.id,
  name: bot.name,
  title: null,
  avatarSeed: bot.id,
  hidden: bot.hidden,
  visibility: "private",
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
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return Response.json({ detail: "Not found." }, { status: 404 });
    const path = inOrg[1] as string;
    seen.push(`${request.method} ${path}${url.search}`);
    if (path === "/bots" && request.method === "GET") {
      // As the server lists them: the ones the caller hid with hidden=true, else the ones they didn't.
      const hidden = url.searchParams.get("hidden") === "true";
      return Response.json({
        bots: bots.filter((bot) => bot.hidden === hidden).map(answer),
        nextCursor: null,
      });
    }
    const unhide = /^\/bots\/([^/]+)\/unhide$/.exec(path)?.[1];
    if (unhide && request.method === "POST") {
      if (refuses)
        return Response.json(
          { detail: "You can't show this Bot.", code: "FORBIDDEN" },
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        );
      bots = bots.map((bot) =>
        bot.id === unhide ? { ...bot, hidden: false } : bot,
      );
      const bot = bots.find((each) => each.id === unhide);
      return bot
        ? Response.json({ bot: answer(bot) })
        : Response.json({ detail: "Not found." }, { status: 404 });
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** Every button on the screen, with what it was drawn with. */
type Press = {
  accessibilityLabel?: string;
  accessibilityState?: { expanded?: boolean; disabled?: boolean };
  onPress?: () => void;
};
const buttons = new Set<Press>();
const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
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
mock.module("expo-file-system", () => ({ File: class {} }));
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  AccessibilityInfo: { announceForAccessibility: () => {} },
  View: children,
  // Each button on the screen now, as last drawn; one the screen takes away leaves.
  Pressable: (props: Press & { children?: ReactNode }) => {
    const mounted = useRef<Press | null>(null);
    useEffect(() => {
      if (mounted.current) buttons.delete(mounted.current);
      mounted.current = props;
      buttons.add(props);
    });
    useEffect(
      () => () => {
        if (mounted.current) buttons.delete(mounted.current);
      },
      [],
    );
    return createElement(Fragment, null, props.children);
  },
}));
mock.module("../../src/icons", () => iconFakes(nothing));
mock.module("../../src/components", () => ({
  BotOrb: nothing,
  Icon: nothing,
  // Nothing on the screen draws an element: the buttons say what they are by their role and name.
  Text: nothing,
}));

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
const { HiddenBots, useHiddenBots } = await import(
  "../../src/personal-order/hidden-bots"
);

let errors: string[] = [];
let opened: string[] = [];
/** The foot of the Bots tab as the tab mounts it, with the tab's own read of the Bots on its list beside it. */
function Foot() {
  useLoad(queries.bots());
  const hidden = useHiddenBots(true, true);
  return createElement(HiddenBots, {
    bots: hidden.bots ?? [],
    onOpen: (botId: string) => opened.push(botId),
    onError: (message: string) => errors.push(message),
  });
}

let close: (() => void) | undefined;
async function openTab() {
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
      createElement(Foot),
    ),
  );
  close = () => root.unmount();
  await waitUntil(
    () => queryClient.getQueryData(queries.bots().queryKey) !== undefined,
    "the list above read",
    { within: 3_000 },
  );
}

/** The buttons drawn last: each render draws them again. */
const drawn = () => [...buttons];
const heading = () =>
  drawn().findLast((each) => each.accessibilityState?.expanded !== undefined);
const showFor = (name: string) =>
  drawn().findLast((each) => each.accessibilityLabel === `Show ${name}`);
const listed = () =>
  (
    queryClient.getQueryData<{ id: string }[]>(queries.bots().queryKey) ?? []
  ).map((bot) => bot.id);

beforeEach(() => {
  seen.length = 0;
  buttons.clear();
  errors = [];
  opened = [];
  refuses = false;
  queryClient.clear();
  setSignedInPerson("ada");
  bots = [
    { id: "research", name: "Research", hidden: false },
    { id: "old-helper", name: "Old helper", hidden: true },
    { id: "travel", name: "Travel", hidden: true },
  ];
});
afterEach(() => {
  close?.();
  close = undefined;
});
afterAll(() => {
  server.stop(true);
});

test("the Hidden section lists the Bots the person hid, folded; Show puts one back on the list and out of the section", async () => {
  await openTab();
  await waitUntil(() => heading() !== undefined, "the Hidden section", {
    within: 3_000,
  });
  expect(seen).toContain("GET /bots?hidden=true&limit=100");
  // Folded at first: no Bot's Show is drawn until it opens.
  expect(heading()?.accessibilityState?.expanded).toBe(false);
  expect(showFor("Old helper")).toBeUndefined();

  heading()?.onPress?.();
  await waitUntil(() => showFor("Old helper") !== undefined, "Show drawn", {
    within: 3_000,
  });
  expect(heading()?.accessibilityState?.expanded).toBe(true);
  expect(listed()).toEqual(["research"]);

  seen.length = 0;
  showFor("Old helper")?.onPress?.();
  await waitUntil(
    () => listed().includes("old-helper"),
    () =>
      `Old helper back on the list: ${JSON.stringify({ listed: listed(), seen, errors })}`,
    { within: 3_000 },
  );
  expect(seen).toContain("POST /bots/old-helper/unhide");
  // The section is read again too, and draws only the Bot still hidden.
  await waitUntil(
    () => showFor("Travel") !== undefined && !showFor("Old helper"),
    "the section without Old helper",
    { within: 3_000 },
  );
  expect(errors).toEqual([]);
});

test("a hidden Bot opens its chat from the section, as a row above does", async () => {
  await openTab();
  await waitUntil(() => heading() !== undefined, "the Hidden section", {
    within: 3_000,
  });
  heading()?.onPress?.();
  await waitUntil(
    () => drawn().some((each) => each.accessibilityLabel === "Travel"),
    "Travel's row",
    { within: 3_000 },
  );
  drawn()
    .findLast((each) => each.accessibilityLabel === "Travel")
    ?.onPress?.();
  expect(opened).toEqual(["travel"]);
});

test("a refused Show says why, and the Bot stays hidden", async () => {
  refuses = true;
  await openTab();
  await waitUntil(() => heading() !== undefined, "the Hidden section", {
    within: 3_000,
  });
  heading()?.onPress?.();
  await waitUntil(() => showFor("Old helper") !== undefined, "Show drawn", {
    within: 3_000,
  });
  showFor("Old helper")?.onPress?.();
  await waitUntil(() => errors.length > 0, "the refusal", { within: 3_000 });
  expect(errors).toEqual(["You can't show this Bot."]);
  expect(listed()).toEqual(["research"]);
});

test("nothing is drawn while the person has hidden nothing", async () => {
  bots = bots.map((bot) => ({ ...bot, hidden: false }));
  await openTab();
  await waitUntil(
    () => seen.includes("GET /bots?hidden=true&limit=100"),
    "the hidden Bots read",
    { within: 3_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(heading()).toBeUndefined();
});
