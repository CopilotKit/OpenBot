/**
 * Account's organization rows and More in the new design, driven for real: Account (app/(tabs)/(account)/account.tsx)
 * with the phone's one query cache and the generated client against a stand-in OpenBot. Each row is pressed and where
 * it went is recorded: the phone's own screens, or the web app's page in the phone's browser.
 *
 * - An owner on an OpenBot that bills and counts usage sees Switch organization, Organization with the invitations
 *   waiting, Billing with where the plan stands, Usage and Admin settings, then Explore Bots, Artifacts and the Inbox.
 *   Each web row opens the web app's own route on the address people open it at (`appUrl`, not the API's address),
 *   in the organization the person works in.
 * - A member on an OpenBot with no plan and no usage count sees neither Billing, Usage nor Admin settings, and the web
 *   app's pages open on the phone's own server, where an OpenBot that sends no `appUrl` serves them.
 * - Home's trial chip (src/home/plan-chip.tsx) is a button that opens the same Billing page.
 *
 * Only the phone is stood in for: the rows draw nothing and say what is on the screen, the glyphs, the push library,
 * the Appearance control and the share sheet; the browser is the record of what was opened.
 *
 *   cd mobile && bun test ./tests/with-packages/account-organization.check.ts
 */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode, useEffect } from "react";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { iconFakes } from "./icon-fakes";

/** The stand-in OpenBot as the person finds it. */
type Scene = {
  role: string;
  /** The organization's plan, or undefined for an OpenBot without plans (404). */
  plan?: {
    required: boolean;
    status: string;
    freeRunsUsedPercent?: number;
    freeRunsUsed?: number;
    freeRunsLimit?: number;
  };
  tokenUsage?: boolean;
  appUrl?: string;
  /** The invitations the person was sent, by status. */
  invitations: string[];
};
let scene: Scene = { role: "member", invitations: [] };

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
            name: "Northstar",
            role: scene.role,
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (pathname === "/api/v2/organizations/org_work/deployment")
      return Response.json({
        redesign: true,
        hostedSignIn: true,
        bugReports: true,
        ...(scene.tokenUsage !== undefined
          ? { tokenUsage: scene.tokenUsage }
          : {}),
        ...(scene.appUrl ? { appUrl: scene.appUrl } : {}),
      });
    if (pathname === "/api/v2/organizations/org_work/plan")
      return scene.plan
        ? Response.json(scene.plan)
        : Response.json(
            { code: "NOT_FOUND", detail: "Not found." },
            { status: 404 },
          );
    if (pathname === "/api/v2/people/me/invitations")
      return Response.json({
        invitations: scene.invitations.map((status, index) => ({
          id: `inv_${index}`,
          organization: { id: `org_${index}`, name: `Team ${index}` },
          role: "member",
          status,
          invitedBy: { name: "Grace", email: "grace@example.com" },
          createdAt: "2026-12-30T10:00:00.000Z",
          expiresAt: "2027-01-06T10:00:00.000Z",
        })),
        nextCursor: null,
      });
    if (pathname === "/api/v2/people/me/account-deletion")
      return Response.json({ status: "none" });
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});
const serverUrl = `http://127.0.0.1:${server.port}`;

/** Where the screens sent the person: a screen of the phone's, or a page in the browser. */
const went: string[] = [];

/** What is on the screen: each row by title, with what a screen reader hears of it and its press. */
type Row = { title: string; spoken?: string; onPress?: () => void };
const rows = new Map<object, Row>();
const shown = () => [...rows.values()];
const titles = () => shown().map((row) => row.title);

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
  serverUrl,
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
  router: { push: (href: string) => went.push(href) },
  useFocusEffect: () => {},
  Redirect: nothing,
}));
mock.module("react-native", () => ({
  View: children,
  // A press target says it is on the screen, as a row does: Home's trial chip is one.
  Pressable: (props: {
    accessibilityLabel?: string;
    accessibilityHint?: string;
    onPress?: () => void;
  }) =>
    createElement(listed, {
      title: props.accessibilityLabel ?? "",
      ...(props.accessibilityHint ? { spoken: props.accessibilityHint } : {}),
      ...(props.onPress ? { onPress: props.onPress } : {}),
    }),
  // The phone's browser: what it was asked to open.
  Linking: {
    openURL: async (url: string) => {
      went.push(url);
    },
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
  ListHeading: nothing,
  Notice: nothing,
  PersonAvatar: nothing,
  ScrollScreen: children,
  SettingRow: listed,
  Text: nothing,
}));
mock.module("../../src/icons", () => iconFakes(nothing));
mock.module("react-native-svg", () => ({ default: nothing, Circle: nothing }));
mock.module("uniwind", () => ({ useUniwind: () => ({ theme: "light" }) }));
mock.module("../../src/account/appearance-row", () => ({
  AccountAppearance: nothing,
}));
mock.module("../../src/account/account-list", () => ({
  AccountHeading: (props: { title: string }) =>
    createElement(listed, { title: `# ${props.title}` }),
  AccountPerson: nothing,
  AccountRow: listed,
  AccountPill: nothing,
  AccountCount: nothing,
}));

const { createRoot } = await import("react-dom/client");
const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { default: Account } = await import("../../app/(tabs)/(account)/account");
const { HomePlanChip } = await import("../../src/home/plan-chip");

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
/**
 * Draw Account for `person` and wait until `ready` says everything it reads is on it. The phone reads a person's
 * organizations once per sign-in, so each test signs in as its own person.
 */
async function open(
  person: string,
  ready: (titles: string[]) => boolean,
  screen: ReactNode = createElement(Account),
) {
  close?.();
  setSignedInPerson(person);
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: page,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Element);
  root.render(
    createElement(QueryClientProvider, { client: queryClient }, screen),
  );
  close = () => root.unmount();
  await waitUntil(
    async () => ready(titles()),
    () => `What is on the screen: ${JSON.stringify(titles())}`,
    SOON,
  );
}

/** Every row the organization's heading and More can hold. */
const ORGANIZATION_AND_MORE = new Set([
  "# Northstar",
  "Switch organization",
  "Organization",
  "Billing",
  "Usage",
  "Admin settings",
  "# More",
  "Explore Bots",
  "Artifacts",
  "Inbox",
]);

/** Each of those rows on the screen, by title, with where pressing it goes. */
function organizationAndMore(): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const row of shown()) {
    if (!ORGANIZATION_AND_MORE.has(row.title)) continue;
    went.length = 0;
    row.onPress?.();
    found[row.title] = [...went];
  }
  return found;
}

afterEach(() => {
  close?.();
  close = undefined;
  queryClient.clear();
});
afterAll(() => {
  server.stop(true);
});

test("an owner where OpenBot bills and counts usage: every row, each opening the web app's page on its own address, in their organization", async () => {
  scene = {
    role: "owner",
    plan: { required: true, status: "free" },
    tokenUsage: true,
    appUrl: "https://my.openbot.example/some/where",
    invitations: ["pending", "accepted", "pending", "expired"],
  };
  await open(
    "ada",
    (now) => now.includes("Billing") && now.includes("Admin settings"),
  );
  const web = (path: string) =>
    `https://my.openbot.example${path}?organization=org_work`;
  expect(organizationAndMore()).toEqual({
    "# Northstar": [],
    "Switch organization": ["/organizations"],
    Organization: [web("/settings/organization")],
    Billing: [web("/settings/billing")],
    Usage: [web("/settings/usage")],
    "Admin settings": [web("/admin")],
    "# More": [],
    "Explore Bots": [web("/bots")],
    Artifacts: [web("/artifacts")],
    Inbox: ["/notifications"],
  });
  // The count beside Organization is the invitations still pending, and Billing says where the plan stands.
  await waitUntil(
    async () =>
      shown().find((row) => row.title === "Organization")?.spoken ===
      "2 invitations waiting",
    () => `Organization, which says ${JSON.stringify(shown())}`,
    SOON,
  );
  expect(shown().find((row) => row.title === "Billing")?.spoken).toBe(
    "Free trial",
  );
  // Everything Account had stays: Report a problem, Sign out and Delete account.
  expect(titles()).toEqual(
    expect.arrayContaining(["Report a problem", "Sign out", "Delete account"]),
  );
});

test("Home's trial chip opens Billing on the web app, as Account's Billing row does", async () => {
  scene = {
    role: "member",
    plan: {
      required: true,
      status: "free",
      freeRunsUsedPercent: 42,
      freeRunsUsed: 212,
      freeRunsLimit: 500,
    },
    appUrl: "https://my.openbot.example",
    invitations: [],
  };
  await open(
    "linus",
    (now) => now.some((title) => title.startsWith("Free trial")),
    createElement(HomePlanChip, { signedIn: true }),
  );
  // The web app's address waits on what the OpenBot and the person's organizations say.
  await waitUntil(
    async () =>
      queryClient.getQueryState(["deployment"])?.status === "success" &&
      queryClient.getQueryState(["organizations"])?.status === "success",
    () => "the deployment and the organizations, read",
    SOON,
  );
  const chip = shown().find((row) => row.title.startsWith("Free trial"));
  expect(chip?.spoken).toBe("Opens Billing in your browser");
  went.length = 0;
  chip?.onPress?.();
  expect(went).toEqual([
    "https://my.openbot.example/settings/billing?organization=org_work",
  ]);
});

test("a member where OpenBot needs no plan and counts no usage: no Billing, Usage or Admin settings, and pages on the phone's own server", async () => {
  scene = { role: "member", invitations: [] };
  await open(
    "grace",
    (now) =>
      now.includes("Switch organization") && now.includes("Delete account"),
  );
  // Let the plan's and the invitations' answers land before reading what is shown.
  await waitUntil(
    async () =>
      queryClient.getQueryState(["organizationPlan"])?.status === "success" &&
      queryClient.getQueryState(["invitationsWaiting"])?.status === "success",
    () => "the plan and the invitations, read",
    SOON,
  );
  const web = (path: string) => `${serverUrl}${path}?organization=org_work`;
  expect(organizationAndMore()).toEqual({
    "# Northstar": [],
    "Switch organization": ["/organizations"],
    Organization: [web("/settings/organization")],
    "# More": [],
    "Explore Bots": [web("/bots")],
    Artifacts: [web("/artifacts")],
    Inbox: ["/notifications"],
  });
  expect(shown().find((row) => row.title === "Organization")?.spoken).toBe(
    undefined,
  );
});
