/**
 * Notifications in the new design, driven for real: the screen (app/notification-settings.tsx) and a kind's page
 * (app/notification-kind.tsx), with the phone's one query cache and the generated client against a stand-in OpenBot
 * that answers as the real one does: the person's preferences, where each kind goes, the ways it can send by, the
 * morning brief, the checks across Bots and the person's role, and that saves a change of route and answers it back.
 *
 * With the new design: Proactivity, Morning brief ("Weekdays · 8:00 AM") and Checks across Bots first; each kind says
 * where it goes ("OpenBot only" for none) and opens its page; an admin's connector requests are last; a switch on a
 * kind's page saves that kind's route alone, and Notifications says the new route. Without it: today's screen, every
 * kind's switches on it, unchanged.
 *
 * Only the phone is stood in for: the rows and switches draw nothing and say what is on the screen.
 *
 *   cd mobile && bun test ./tests/with-packages/notifications-design.check.ts
 */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type ComponentType,
  createElement,
  Fragment,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";

/** Whether the stand-in OpenBot offers the new design, and the person's role there. */
let offered = true;
let role = "admin";
/** Where each kind goes, as the stand-in keeps it; each PATCH changes it and is recorded. */
let routing: Record<string, unknown> = {};
const patches: unknown[] = [];

const ORG = "/api/v2/organizations/org_work";
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          { id: "org_work", slug: "work", name: "Work", role, active: true },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (pathname === `${ORG}/deployment`)
      return Response.json({
        redesign: offered,
        edition: "enterprise",
        hostedSignIn: true,
      });
    if (pathname === `${ORG}/people/me`)
      return Response.json({ person: { id: "ada", name: "Ada", role } });
    if (pathname === `${ORG}/people/me/preferences`)
      return Response.json({ proactive: "on" });
    if (pathname === `${ORG}/check-ins`)
      return Response.json({ checkIns: [], allowed: true, nextCursor: null });
    if (pathname === `${ORG}/notification-transports`)
      return Response.json({
        notificationTransports: [
          { id: "push", title: "Push" },
          { id: "slack", title: "Slack" },
        ],
        nextCursor: null,
      });
    if (pathname === `${ORG}/people/me/notification-settings`) {
      if (request.method === "PATCH") {
        const body = (await request.json()) as {
          routing: Record<string, unknown>;
        };
        patches.push(body);
        routing = { ...routing, ...body.routing };
      }
      return Response.json({
        routing,
        appAccessRequestChannels: [
          { id: "push", title: "Push" },
          { id: "email", title: "Email" },
        ],
      });
    }
    if (pathname === `${ORG}/people/me/morning-brief`)
      return Response.json({
        enabled: true,
        time: "08:00",
        timeZone: "America/Los_Angeles",
        weekdays: [1, 2, 3, 4, 5],
        nextAt: null,
        lastAt: null,
        lastBriefId: null,
      });
    if (pathname === `${ORG}/people/me/chief-of-staff`)
      return Response.json({
        chiefOfStaff: {
          botId: "bot_cos",
          name: "Chief of Staff",
          conversationId: "channel_cos",
          covered: 3,
          intervalMinutes: 240,
        },
        off: null,
      });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** Where the screens sent the person, in order, as an address. */
const pushed: string[] = [];
let params: Record<string, string> = {};
let redirected: string | null = null;

/** What is on the screen: each row, heading and switch, by what it says. */
type Shown = {
  kind: "row" | "switch" | "heading";
  title: string;
  description?: string;
  value?: boolean;
  onPress?: () => void;
  onValueChange?: (on: boolean) => void;
};
const shown = new Map<object, Shown>();
const all = () => [...shown.values()];
const rowsShown = () =>
  all()
    .filter((one) => one.kind === "row")
    // A clock's narrow space ("8:00 AM") read as a space.
    .map((one) => `${one.title}: ${one.description ?? ""}`.replace(/\s/g, " "));
const switchNamed = (name: string) =>
  all().find((one) => one.kind === "switch" && one.title === name);

const nothing = () => null;
const children = (props: { children?: ReactNode }) =>
  createElement(Fragment, null, props.children);
/** Something that says it is on the screen while it is, and draws what it holds. */
const says =
  (kind: Shown["kind"], read: (props: never) => Omit<Shown, "kind">) =>
  (props: { children?: ReactNode; trailing?: ReactNode }) => {
    // One entry for as long as it is on the screen, in the order things came, changed in place as it changes.
    const key = useRef({}).current;
    useEffect(() => {
      shown.set(key, { kind, ...read(props as never) });
    });
    useEffect(
      () => () => {
        shown.delete(key);
      },
      [key],
    );
    return createElement(Fragment, null, props.trailing, props.children);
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
  router: {
    push: (href: string | { pathname: string; params?: object }) =>
      pushed.push(
        typeof href === "string"
          ? href
          : `${href.pathname}?${new URLSearchParams(href.params as Record<string, string>)}`,
      ),
  },
  useLocalSearchParams: () => params,
  useFocusEffect: () => {},
  Redirect: (props: { href: string }) => {
    redirected = props.href;
    return null;
  },
  Stack: Object.assign(children, { Screen: nothing }),
}));
mock.module("react-native", () => ({ View: children }));
mock.module("../../src/components", () => ({
  Icon: nothing,
  BotOrb: nothing,
  Notice: nothing,
  ScrollScreen: children,
  Text: nothing,
  EmptyState: nothing,
  PrimaryButton: nothing,
  Row: says(
    "row",
    (props: { title: string; description?: string; onPress?: () => void }) => ({
      title: props.title,
      description: props.description,
      onPress: props.onPress,
    }),
  ),
  Rows: children,
  Section: says("heading", (props: { title?: string }) => ({
    title: props.title ?? "",
  })),
  Toggle: says(
    "switch",
    (props: {
      label: string;
      value: boolean;
      onValueChange: (on: boolean) => void;
    }) => ({
      title: props.label,
      value: props.value,
      onValueChange: props.onValueChange,
    }),
  ),
}));
mock.module("heroui-native/button", () => ({ Button: nothing }));
mock.module("../../src/menu-row", () => ({ MenuRow: nothing }));
mock.module("../../src/components/status-tint", () => ({
  statusFill: () => "",
}));
const glyphs = [
  ...(
    await Bun.file(new URL("../../src/icons.ts", import.meta.url)).text()
  ).matchAll(/default as (Icon\w+)/g),
].map((match) => match[1] as string);
mock.module("../../src/icons", () =>
  Object.fromEntries(glyphs.map((name) => [name, nothing])),
);

const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { default: Notifications } = await import(
  "../../app/notification-settings"
);
const { default: KindPage } = await import("../../app/notification-kind");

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

let close: (() => void) | undefined;
async function open(screen: ComponentType, ready: () => boolean) {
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
    async () => ready(),
    () => `the screen, which shows ${JSON.stringify(all())}`,
    SOON,
  );
}

function press(title: string): string[] {
  const row = all().find((one) => one.kind === "row" && one.title === title);
  if (!row?.onPress) throw new Error(`No row to press: ${title}`);
  pushed.length = 0;
  row.onPress();
  return [...pushed];
}

afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
  shown.clear();
  params = {};
  redirected = null;
});
afterAll(() => {
  server.stop(true);
});

test("the new design's Notifications: its first rows, then where each kind goes, each opening its page", async () => {
  offered = true;
  role = "admin";
  routing = {
    progress: [],
    decision: ["push"],
    question: "all",
    attention: ["slack"],
    appAccessRequest: ["email"],
  };
  await open(Notifications, () =>
    rowsShown().some((row) => row.startsWith("Connector requests")),
  );
  await waitUntil(
    async () => rowsShown().length === 8,
    () => `every row: ${JSON.stringify(rowsShown())}`,
    SOON,
  );
  expect(rowsShown().sort()).toEqual(
    [
      "Proactivity: Let your Bots look for work that needs your input.",
      "Morning brief: Weekdays · 8:00 AM",
      "Checks across Bots: Schedule, connections and recent checks.",
      "Progress: OpenBot only",
      "Decisions: Push",
      "Questions: Push · Slack",
      "Something needs your input: Slack",
      "Connector requests: Email",
    ].sort(),
  );
  // The kinds in the design's order, drawn together.
  const kinds = rowsShown()
    .map((row) => row.split(":")[0])
    .filter((title) =>
      [
        "Progress",
        "Decisions",
        "Questions",
        "Something needs your input",
      ].includes(title ?? ""),
    );
  expect(kinds).toEqual([
    "Progress",
    "Decisions",
    "Questions",
    "Something needs your input",
  ]);
  expect(switchNamed("Proactivity")?.value).toBe(true);
  expect(press("Morning brief")).toEqual(["/morning-brief"]);
  expect(press("Checks across Bots")).toEqual(["/chief-of-staff"]);
  expect(press("Decisions")).toEqual(["/notification-kind?kind=decision"]);
  expect(press("Connector requests")).toEqual([
    "/notification-kind?kind=connector-requests",
  ]);
});

test("a member isn't offered connector requests", async () => {
  offered = true;
  role = "member";
  routing = {
    progress: [],
    decision: [],
    question: [],
    attention: [],
    appAccessRequest: "all",
  };
  await open(Notifications, () =>
    rowsShown().some((row) => row.startsWith("Something needs your input")),
  );
  // Read once more after the role is in, so nothing arrives late.
  await waitUntil(
    async () => queryClient.getQueryData(["me"]) !== undefined,
    () => "the person's role",
    SOON,
  );
  expect(rowsShown().some((row) => row.startsWith("Connector requests"))).toBe(
    false,
  );
});

test("a kind's page: a switch per way, and turning one on saves that kind's route alone", async () => {
  offered = true;
  role = "member";
  routing = {
    progress: [],
    decision: ["push"],
    question: "all",
    attention: [],
    appAccessRequest: "all",
  };
  patches.length = 0;
  params = { kind: "decision" };
  await open(KindPage, () => switchNamed("Decisions by Slack") !== undefined);
  expect(switchNamed("Decisions by Push")?.value).toBe(true);
  expect(switchNamed("Decisions by Slack")?.value).toBe(false);
  switchNamed("Decisions by Slack")?.onValueChange?.(true);
  await waitUntil(
    async () => patches.length === 1,
    () => "the change, saved",
    SOON,
  );
  // Push and Slack on, Teams and SMS off: a list, not "all".
  expect(patches[0]).toEqual({ routing: { decision: ["push", "slack"] } });
  await waitUntil(
    async () => switchNamed("Decisions by Slack")?.value === true,
    () => `the switch as saved: ${JSON.stringify(all())}`,
    SOON,
  );

  // Notifications says where it goes now.
  await open(Notifications, () =>
    rowsShown().includes("Decisions: Push · Slack"),
  );
});

test("an admin's connector requests page saves only their route", async () => {
  offered = true;
  role = "admin";
  routing = {
    progress: [],
    decision: [],
    question: [],
    attention: [],
    appAccessRequest: "all",
  };
  patches.length = 0;
  params = { kind: "connector-requests" };
  await open(
    KindPage,
    () => switchNamed("Someone requests a connector by Email") !== undefined,
  );
  switchNamed("Someone requests a connector by Email")?.onValueChange?.(false);
  await waitUntil(
    async () => patches.length === 1,
    () => "saved",
    SOON,
  );
  expect(patches[0]).toEqual({
    routing: { appAccessRequest: ["push", "slack", "teams", "sms"] },
  });
});

test("without the new design, Notifications is today's, every kind's switches on it, and a kind's page goes back there", async () => {
  offered = false;
  role = "member";
  routing = {
    progress: [],
    decision: ["push"],
    question: [],
    attention: [],
    appAccessRequest: "all",
  };
  await open(
    Notifications,
    () => switchNamed("Decisions by Push") !== undefined,
  );
  expect(switchNamed("Proactivity from all your Bots")?.value).toBe(true);
  expect(switchNamed("Decisions by Push")?.value).toBe(true);
  expect(
    all().some(
      (one) => one.kind === "heading" && one.title === "Where updates go",
    ),
  ).toBe(false);
  expect(rowsShown().some((row) => row.startsWith("Morning brief"))).toBe(
    false,
  );

  params = { kind: "decision" };
  await open(KindPage, () => redirected !== null);
  expect(redirected).toBe("/notification-settings");
});
