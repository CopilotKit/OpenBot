import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CHECKS_SAID } from "@openbot/shared/coordinator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import {
  type MainChatViewInput,
  useMainChatView,
} from "@/components/main-chat/use-main-chat-view";
import { authKeys } from "@/lib/auth/queries";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { conversationPath, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * THE CHIEF OF STAFF IS THE INBOX IN 1.5: NO SCREEN NAMES ITS BOT.
 *
 * Found on staging (1.5, build 328): a finding, "AWS sign-in expired", was worked in a subthread the
 * coordinator's Bot drives, and the message box said "Chief of Staff is driving", with "Back to Chief
 * of Staff" over it. The server still makes that Bot, named "Chief of Staff", for everyone who uses a
 * Bot; the new design hid it from every list, but the driver bar and the heading took its name
 * straight from the Bot list. Every name a screen says for a Bot now goes through the one rule
 * (`Listed.shown`): in the new design the coordinator's Bot is the checks across Bots, whose work is
 * the Inbox's, and today's design names it as before.
 *
 * Everything below `fetch` is real: the hooks, the generated client, the query cache.
 */
const NativeResponse = globalThis.Response;
const FINDING = "sub-aws-sign-in";
const CHIEF = {
  id: "cos",
  name: "Chief of Staff",
  seed: "cos",
  finish: null,
};
/** What getChiefOfStaff answers: the person's coordinator, OpenBot's own Bot. */
const STATE = {
  chiefOfStaff: {
    botId: CHIEF.id,
    name: CHIEF.name,
    conversationId: "main-cos",
    checkInId: "chk_cos",
    createdAt: "2026-12-30T09:00:00.000Z",
    lastRun: null,
    nextSweepAt: "2026-12-31T10:00:00.000Z",
    intervalMinutes: 60,
    covered: 2,
    apps: 2,
    paused: false,
    hasLooked: true,
    builtIn: true,
  },
  off: null,
};

let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  setCurrentOrganization("org-1");
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      // The finding's subthread: the coordinator's Bot leads it and drives it.
      if (url.pathname === conversationPath(FINDING))
        return NativeResponse.json({
          conversation: {
            id: FINDING,
            // As the server answers: a one-Bot conversation is named by its Bot, titled by its summary.
            name: CHIEF.name,
            summary: "AWS sign-in expired",
            botIds: [CHIEF.id],
            threadId: "thread-aws",
            active: true,
            lastMessageAt: null,
            originConversationId: "main-cos",
            driver: "bot",
            tookOver: false,
            run: 1,
          },
        });
      if (url.pathname === conversationPath(FINDING, "/messages"))
        return NativeResponse.json({ messages: [], nextCursor: null });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** The new design on or off, a server that serves main chats, and the person's coordinator in hand. */
function serve(redesign: boolean) {
  queryClient.setQueryData(authKeys.currentUser(), { id: "person-1" });
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    redesign,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
  queryClient.setQueryData(chiefOfStaffKeys.state, STATE);
}

const NO_EVENTS: MainChatViewInput["agent"] = {
  subscribe: () => ({ unsubscribe: () => undefined }),
};

/** The finding's subthread as the conversation screen draws it: its heading, then the bar or the box. */
function Finding() {
  const channel = useQuery(channelQueryOptions(FINDING)).data;
  const listed = useListedBot();
  if (!channel || !listed.ready) return null;
  return <FindingScreen channel={channel} />;
}

function FindingScreen({ channel }: { channel: AgentChannel }) {
  const listed = useListedBot();
  const view = useMainChatView({
    channel,
    agent: NO_EVENTS,
    messages: [],
    // The Bot list, as the screen reads it: the coordinator's Bot under its stored name.
    bots: new Map([[CHIEF.id, CHIEF]]),
  });
  return (
    <div>
      <MainChatHeading bot={listed.shown(CHIEF)} channel={channel} />
      {view.inPlaceOfComposer ?? (
        <fieldset aria-label="Message box">The box</fieldset>
      )}
    </div>
  );
}

function draw(redesign: boolean) {
  serve(redesign);
  const router = createRouter({
    routeTree: createRootRoute({ component: Finding }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("in the new design, a finding the coordinator's Bot drives is run by the checks across Bots, never by Chief of Staff", async () => {
  const view = draw(true);
  const takeOver = await view.findByRole("button", { name: "Take over" });
  const bar = takeOver.closest("[data-slot='driver-bar']");
  if (!(bar instanceof HTMLElement)) throw new Error("No driver bar.");
  // The driver line reads as the Inbox's work, with no Bot's orb in it.
  expect(within(bar).getByText(CHECKS_SAID.driving)).toBeTruthy();
  expect(within(bar).queryByRole("img")).toBeNull();
  // Back goes to the Inbox, where the finding is, never to the coordinator's hidden chat.
  const back = view.getByRole("link", { name: CHECKS_SAID.back });
  expect(back.getAttribute("href")).toBe(CHECKS_SAID.backPath);
  expect(
    view.getByRole("heading", { name: "AWS sign-in expired" }),
  ).toBeTruthy();
  // Nowhere on the screen: not the driver line, not the heading, not a label.
  expect(view.container.textContent).not.toContain("Chief of Staff");
  expect(view.container.innerHTML).not.toContain("Chief of Staff");
});

test("in today's design the coordinator's Bot keeps its name", async () => {
  serve(false);
  function Name() {
    const listed = useListedBot();
    return <output>{listed.shown(CHIEF).name}</output>;
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Name />
    </QueryClientProvider>,
  );
  expect((await view.findByRole("status")).textContent).toBe("Chief of Staff");
});
