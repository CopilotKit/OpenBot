import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppsSections } from "@/components/bot-profile/access";
import { SharingSections } from "@/components/bot-profile/sharing";
import type { AgentProfile } from "@/lib/agents/queries";
import type { AppAccess } from "@/lib/app-access/queries";
import { queryClient } from "@/query-client";
import { meResponse } from "./accounts-api";
import { appAccess } from "./app-access-fixture";
import {
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import {
  answerBotsList,
  answerTeamBots,
  botPath,
  botResponse,
  noContent,
  type SentRequest,
  sentRequest,
  teamBotConsentPath,
} from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot shared with the organization uses each person's own account at a Personal app, asked
 * first, whoever gave it the app. The server says so per app (`teammatesUse`, "own"). Found with a
 * customer: a colleague asked a shared Bot for "my last five emails" and got its owner's.
 *
 * - The owner (or an admin) is told on the Sharing page which apps people use on their own account.
 * - Somebody else's shared Bot on their own account offers Allow before the first message, which
 *   records a standing yes and reads the app again.
 * - An OpenBot that doesn't send the field, or sends a value this browser doesn't know, says nothing.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "finance",
  name: "Finance",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "f",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/** Gmail, which each person uses on their own account. */
const OWN_GMAIL = appAccess({ teammatesUse: "own" });
/** Slack on the organization's shared account: nobody's own. */
const SHARED_SLACK = appAccess({
  key: "composio-slack",
  displayName: "Slack",
  account: "shared",
  accountHolder: null,
  teammatesUse: null,
});

/**
 * The server for one Bot's pages. `apps` answers listBotApps, read again after every write;
 * `answer` decides it after a write, as the server would.
 */
function serving(options: {
  apps: () => AppAccess[];
  role?: "admin" | "user";
  /** Whether the Bot is the person's own, as getBot says. */
  mine?: boolean;
}) {
  const writes: SentRequest[] = [];
  const reads: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const sent = sentRequest(input, init);
    if (sent.method !== "GET" && url.endsWith("/answer-consent")) {
      writes.push(sent);
      return noContent();
    }
    if (url.startsWith(botAppsPath(BOT.id))) {
      reads.push(url);
      return botAppsResponse(options.apps());
    }
    if (url === botPath(BOT.id))
      return botResponse({ ...BOT, mine: options.mine ?? true });
    // The owner's own connected Gmail, theirs to give.
    if (url.startsWith(GIVEABLE_APPS_PATH))
      return giveableAppsResponse([
        {
          key: "composio-gmail",
          displayName: "Gmail",
          logo: null,
          account: "personal",
        },
      ]);
    if (url.startsWith(botGrantsPath(BOT.id))) return botGrantsResponse();
    if (url.includes("/handoff"))
      return Response.json({
        handoff: {
          enabled: false,
          canGrant: false,
          reachable: [],
          grantable: false,
        },
      });
    if (url.includes("/shared-use/bot/")) return Response.json({ apps: [] });
    if (url.includes("/shared-use")) return Response.json({ requests: [] });
    const teamBots = answerTeamBots(input, init, []);
    if (teamBots) return teamBots;
    const bots = answerBotsList(url, init, { visible: [] });
    if (bots) return bots;
    return meResponse({
      user: {
        id: "me",
        role: options.role ?? "user",
        email: "me@example.test",
        name: "Me",
      },
    });
  }) as unknown as typeof fetch;
  return { writes, reads };
}

/*
 * The app's own query client, as the screens and their writes share it: a write reads its screen
 * again through it, which a client of the test's own would never see.
 */
afterEach(() => queryClient.clear());
// No retries here, and the app's own defaults back for the next file in this process.
const appDefaults = queryClient.getDefaultOptions();
beforeAll(() =>
  queryClient.setDefaultOptions({
    ...appDefaults,
    queries: { ...appDefaults.queries, retry: false },
  }),
);
afterAll(() => queryClient.setDefaultOptions(appDefaults));

function draw(page: React.ReactNode) {
  const client = queryClient;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => page }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The line that names the apps people use on their own account, wherever it is drawn. */
const lines = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-slot="own-accounts"]')] as HTMLElement[];

/** The app's row under "Connectors it can use" (Your apps above it has a row for it too). */
const appRow = async (view: ReturnType<typeof draw>, key: string) => {
  const heading = await view.findByText(
    "Connectors it can use",
    {},
    { timeout: 4000 },
  );
  const section = heading.closest("section") as HTMLElement;
  await waitFor(() =>
    expect(section.querySelector(`[data-app="${key}"]`)).not.toBeNull(),
  );
  return within(section.querySelector(`[data-app="${key}"]`) as HTMLElement);
};

test("the owner's Sharing page names the apps people use on their own accounts, and only those", async () => {
  serving({ apps: () => [OWN_GMAIL, SHARED_SLACK] });
  draw(<SharingSections agent={BOT} />);
  await waitFor(() => expect(lines(document.body)).toHaveLength(1), {
    timeout: 5_000,
  });
  const [line] = lines(document.body);
  expect(line?.getAttribute("role")).toBe("status");
  expect(line?.textContent).toContain("Gmail");
  expect(line?.textContent).not.toContain("Slack");
});

test("an admin viewing somebody else's Bot is told too; a person who only uses it isn't, and nothing is read for them", async () => {
  serving({ apps: () => [OWN_GMAIL], role: "admin", mine: false });
  draw(<SharingSections agent={{ ...BOT, mine: false, canManage: false }} />);
  await waitFor(() => expect(lines(document.body)).toHaveLength(1), {
    timeout: 5_000,
  });
  cleanup();
  queryClient.clear();

  const { reads } = serving({ apps: () => [OWN_GMAIL], mine: false });
  const view = draw(
    <SharingSections agent={{ ...BOT, mine: false, canManage: false }} />,
  );
  expect(
    await view.findByText("Not published", {}, { timeout: 5_000 }),
  ).toBeTruthy();
  expect(lines(document.body)).toHaveLength(0);
  expect(reads).toEqual([]);
});

test("nothing is said where no app is on a person's own account, or the server doesn't say, or says something new", async () => {
  for (const apps of [
    [SHARED_SLACK],
    [appAccess()],
    [appAccess({ teammatesUse: "owner" })],
    [appAccess({ teammatesUse: "somebody-new" })],
  ]) {
    const { reads } = serving({ apps: () => apps });
    const view = draw(<SharingSections agent={BOT} />);
    await view.findByRole("button", { name: /Audience/ }, { timeout: 5_000 });
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await settleReactWork();
    expect(lines(document.body)).toHaveLength(0);
    cleanup();
    queryClient.clear();
  }
});

test("on somebody else's shared Bot, Allow records a standing yes for that app before the first message, and the row reads again", async () => {
  let asks = true;
  const theirs = { ...BOT, mine: false, canManage: false };
  const { writes, reads } = serving({
    apps: () => [
      appAccess({ asksFirst: asks, accountHolder: "you", teammatesUse: "own" }),
    ],
    mine: false,
  });
  const view = draw(<AppsSections agent={theirs} />);
  const gmail = await appRow(view, "composio-gmail");
  const allow = await gmail.findByRole("button", {
    name: "Let Finance use your Gmail account",
  });
  const before = reads.length;
  asks = false;
  const user = userEvent.setup({ document });
  await user.click(allow);
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: teamBotConsentPath("finance"),
        key: expect.stringMatching(/^[0-9a-f]{32}$/),
        body: { serverId: "composio-gmail", decision: "allow_always" },
      },
    ]),
  );
  // Read again, and no longer asking: nothing left to allow.
  await waitFor(() => expect(reads.length).toBeGreaterThan(before));
  await waitFor(() =>
    expect(gmail.queryByRole("button", { name: /Gmail/ })).toBeNull(),
  );
});

test("an app that doesn't ask first offers no Allow", async () => {
  serving({
    apps: () => [appAccess({ asksFirst: false, accountHolder: "owner" })],
    mine: false,
  });
  const view = draw(<AppsSections agent={{ ...BOT, mine: false }} />);
  const gmail = await appRow(view, "composio-gmail");
  expect(gmail.queryByRole("button")).toBeNull();
});
