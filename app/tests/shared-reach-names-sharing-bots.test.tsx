/**
 * WHO A SHARED CONVERSATION REACHES NAMES THE BOTS THAT SHARE IT, on the group screen's real route.
 * Found on staging: the reach badge named the conversation's first Bot, whichever Bot actually shared
 * it. With the starter's private Bot first and a widely shared Bot second, everyone in it, the starter
 * included, was told it reached only the private Bot's people while the second Bot's whole audience
 * could read it. The server now says which Bots share it (`audience.sharedBy`); the badge names those,
 * and where the server doesn't say (an older one), it names no Bot at all.
 *
 * Every member sees every Bot in it (its people, the @ list), as in Slack, Teams and Google Chat, so
 * the badge says the same true reach to each of them: Jordan who started it with both Bots, Avery who
 * uses only Atlas, and Sam who uses neither. What the server answers is its real shape for this case,
 * as the server's own test of it reads it.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Glob } from "bun";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  SHARED_CONVERSATION_SAID,
  sharedWithSaid,
} from "@/components/bot-admin/sharing/conversation-privacy";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { ConversationAudience } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

const CHANNEL = "shared-reach";
const JORDAN = {
  userId: "jordan",
  email: "jordan@example.test",
  name: "Jordan Lee",
  creator: true,
};
const AVERY = {
  userId: "avery",
  email: "avery@example.test",
  name: "Avery Kim",
  creator: false,
};
const SAM = {
  userId: "sam",
  email: "sam@example.test",
  name: "Sam Ortiz",
  creator: false,
};
/** Both Bots are members, named to everyone in it, as listConversationMembers answers. */
const GROUP: GroupFixture = {
  bots: [
    { id: "vesper", name: "Vesper" },
    { id: "atlas", name: "Atlas" },
  ],
  people: [JORDAN, AVERY, SAM],
  messages: [],
};

const VESPER_BOT = { id: "vesper", name: "Vesper", avatarSeed: "vesper" };
const ATLAS_BOT = { id: "atlas", name: "Atlas", avatarSeed: "atlas" };
/** Each reader, and the Bots their own Bots list holds. */
const READERS = [
  { who: "its starter", person: JORDAN, uses: [VESPER_BOT, ATLAS_BOT] },
  { who: "a member who uses only Atlas", person: AVERY, uses: [ATLAS_BOT] },
  { who: "a member who uses neither Bot", person: SAM, uses: [] },
];

/** Who reads it, and the conversation's audience as the server answers it to them. */
let reader = READERS[1] as (typeof READERS)[number];
let audience: ConversationAudience;
const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  setCurrentOrganization("default");
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        redesign: true,
        botAdmin: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: {
          id: reader.person.userId,
          role: "user",
          email: reader.person.email,
        },
      });
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Vesper, Atlas",
          summary: "Launch plan",
          botIds: ["vesper", "atlas"],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
          access: "read_reply",
          audience,
        },
      });
    const bots = answerBotsList(url, init, { visible: reader.uses });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, GROUP);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if ((init?.method ?? "GET").toUpperCase() !== "GET")
      return new Response(null, { status: 204 });
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/*
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type tests see leaves those fields out, hence the cast.
 */
const rootRoute = createRootRoute({
  component: () => (
    <ShellProvider>
      <SidePanelProvider>
        <Outlet />
        <SidePanelHost />
      </SidePanelProvider>
    </ShellProvider>
  ),
});
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
const conversationRoute = GroupRoute.update({
  id: "/group/$channelId",
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof GroupRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => null,
});

function opened() {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([conversationRoute, channelRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/group/${CHANNEL}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The reach badge, once the conversation, Bot Admin and its people are read. */
async function reachBadge(view: ReturnType<typeof opened>) {
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  await view.findByRole("button", { name: "3 people · 2 Bots" });
  await settleReactWork();
  return waitFor(() => {
    const badge = document.querySelector<HTMLElement>(
      '[data-slot="conversation-privacy"]',
    );
    expect(badge).not.toBeNull();
    return badge as HTMLElement;
  });
}

for (const one of READERS)
  test(`to ${one.who}, the badge names the Bot that shares it, never the private Bot listed first`, async () => {
    reader = one;
    audience = {
      private: false,
      shareable: true,
      sharedBy: [{ id: "atlas", name: "Atlas" }],
    };
    const badge = await reachBadge(opened());
    // Its words are what is under test: which Bot's people it says can read the conversation.
    expect(badge.getAttribute("title")).toBe(
      "Shared with people who use Atlas",
    );
    expect(badge.textContent).not.toContain("Vesper");
  }, 15_000);

test("several sharing Bots reach the people of any of them; past two, the rest are counted", () => {
  const bot = (name: string) => ({ id: name.toLowerCase(), name });
  expect(sharedWithSaid([bot("Atlas"), bot("Courier")])).toBe(
    "Shared with people who use Atlas or Courier",
  );
  expect(
    sharedWithSaid([bot("Atlas"), bot("Courier"), bot("Juno"), bot("Ada")]),
  ).toBe("Shared with people who use Atlas, Courier or 2 other Bots");
  expect(sharedWithSaid([])).toBe(SHARED_CONVERSATION_SAID);
});

/*
 * THE CLASS, HELD: the reach badge's words are built in one place, from the server's `sharedBy`.
 * No other screen, on the web or the phone, says whose people can read a conversation by naming a
 * Bot it picked itself.
 */
test("no other source writes whose people a conversation reaches", () => {
  const repo = join(import.meta.dir, "..", "..");
  const offenders: string[] = [];
  for (const root of ["app/src", "mobile/src", "mobile/app"]) {
    for (const file of new Glob("**/*.{ts,tsx}").scanSync(join(repo, root))) {
      const path = `${root}/${file}`;
      if (
        path === "app/src/components/bot-admin/sharing/conversation-privacy.tsx"
      )
        continue;
      if (path.includes("/api/generated/")) continue;
      if (
        /Shared with people who use/.test(
          readFileSync(join(repo, path), "utf8"),
        )
      )
        offenders.push(path);
    }
  }
  expect(offenders).toEqual([]);
});

test("from a server that doesn't say which Bots share it, the badge names no Bot at all", async () => {
  reader = READERS[1] as (typeof READERS)[number];
  audience = { private: false, shareable: true };
  const badge = await reachBadge(opened());
  expect(badge.getAttribute("title")).toBe("Shared conversation");
  expect(badge.textContent).not.toContain("Vesper");
  expect(badge.textContent).not.toContain("Atlas");
}, 15_000);
