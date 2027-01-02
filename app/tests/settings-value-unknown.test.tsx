import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type * as React from "react";
import { ArtifactCollaborationSection } from "@/components/admin/controls/artifact-collaboration-section";
import { ControlsSection } from "@/components/admin/controls/controls-section";
import { AllowlistPreview } from "@/components/admin/controls/network-describe";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotKeyPage } from "@/components/bot-profile/key-page";
import { ModelGatewayRow } from "@/components/bot-profile/model-gateway-row";
import { BotSectionPage } from "@/components/bot-settings/bot-pages";
import { BotsToIncludePage } from "@/components/checks-across-bots/bots-page";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import { ClosedSection } from "@/components/chief-of-staff/closed-section";
import { AppsSection } from "@/components/chief-of-staff/sees-more";
import { TeamPage } from "@/components/edition/for-a-team";
import { CheckInsSection } from "@/components/settings/check-ins";
import { NativeDevices } from "@/components/settings/devices";
import { ConversationListRows } from "@/components/settings/message-list-preference";
import { SessionsPage } from "@/components/settings/sessions";
import { UpdateKindChannels } from "@/components/settings/update-routing";
import type { AgentProfile } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffKeys,
} from "@/lib/chief-of-staff/queries";
import { type ProactiveSetting, proactiveKeys } from "@/lib/proactive";
import { CONVERSATION_VIEW_STORAGE_KEY } from "@/lib/settings/conversation-view";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";
import { SkinPicker } from "@/skins/skin-picker";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A SETTINGS CONTROL WHOSE VALUE ISN'T KNOWN SAYS WHY, whatever kept it from being read: the read
 * failed, the browser is offline (TanStack Query pauses the read), or it failed once and is being
 * asked again (its failure is then `failureReason`, not `error`). Each control that shows a setting
 * read from the server, through the real screen and the app's own query client.
 *
 * FOUND ON THE NEW DESIGN'S NOTIFICATIONS: offline, Proactivity showed a disabled Off switch and
 * nothing said why; its line waited for `error`, which a paused or retrying read never has.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  holdReads = false;
  for (const answer of held.splice(0)) answer();
  onlineManager.setOnline(true);
  await settleReactWork();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let preferencesAsked = 0;
let preferencesAnswer: () => Response;
/** While set, every read is held on its way, as a slow server holds it, until the test ends. */
let holdReads = false;
const held: (() => void)[] = [];

beforeEach(() => {
  preferencesAsked = 0;
  preferencesAnswer = () =>
    Response.json({ error: "Storage down" }, { status: 500 });
  global.fetch = (async (input: RequestInfo | URL) => {
    if (holdReads)
      return new Promise<Response>((answer) =>
        held.push(() =>
          answer(Response.json({ error: "not served" }, { status: 404 })),
        ),
      );
    if (pathOf(input) === pathOf(PREFERENCES_PATH)) {
      preferencesAsked += 1;
      return preferencesAnswer();
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  window.localStorage.setItem(CONVERSATION_VIEW_STORAGE_KEY, "detailed");
  // Signed in, as every settings screen is.
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "me",
    email: "me@example.test",
    role: "user",
    onboarding: null,
  });
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "",
  instructions: "",
  avatarSeed: "g",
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

function inRouter(node: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Every settings control that shows a value read from the server, and the line it says when it can't. */
const CONTROLS: readonly {
  name: string;
  node: () => React.ReactNode;
  said: RegExp;
}[] = [
  {
    name: "Notifications, Proactivity (new design)",
    node: () => <NotificationsChecksRows />,
    said: /Couldn't load your proactivity settings/,
  },
  {
    name: "Chief of Staff settings, Proactivity (today's design)",
    node: () => <CheckInsSection />,
    said: /Couldn't load your proactivity settings/,
  },
  {
    name: "General, Message list emphasis",
    node: () => <ConversationListRows />,
    said: /Couldn't load your message list emphasis/,
  },
  {
    name: "General, Skin",
    node: () => <SkinPicker />,
    said: /Couldn't load the skin saved on your account/,
  },
  {
    name: "A Bot's Notifications level",
    node: () => (
      <BotSectionPage
        back={() => {}}
        bot={BOT}
        open={() => {}}
        screen="reach"
      />
    ),
    said: /Couldn't load how much of Growth Analyst's work reaches you/,
  },
];

for (const control of CONTROLS) {
  test(`offline: ${control.name} says it couldn't load, rather than a bare disabled control`, async () => {
    onlineManager.setOnline(false);
    const view = inRouter(control.node());
    const line = await view.findByText(control.said);
    expect(line.closest("[data-value-unknown]")?.getAttribute("role")).toBe(
      "alert",
    );
    // Nothing went out: the read waits for the connection.
    expect(preferencesAsked).toBe(0);
  });
}

test("retrying: Proactivity says it couldn't load while the read is still being asked again", async () => {
  const view = inRouter(<NotificationsChecksRows />);
  await view.findByText(/Couldn't load your proactivity settings/, undefined, {
    timeout: 4000,
  });
  // Said before the read gave up: it failed once and is being asked again.
  const state = queryClient.getQueryState(
    userPreferencesQueryOptions("me").queryKey,
  );
  expect(state?.status).toBe("pending");
  expect(state?.fetchFailureCount).toBeGreaterThan(0);
});

test("a value read says nothing, and a first read on its way says nothing yet", async () => {
  const answered = Promise.withResolvers<void>();
  preferencesAnswer = () => {
    answered.resolve();
    return preferencesResponse({
      preferences: {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        narration: null,
        skin: "openbot",
        proactive: "on",
      },
    });
  };
  const view = inRouter(<NotificationsChecksRows />);
  expect(view.container.querySelector("[data-value-unknown]")).toBeNull();
  await answered.promise;
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Proactivity for all your Bots" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(view.container.querySelector("[data-value-unknown]")).toBeNull();
});

/*
 * A SETTINGS SECTION THAT DRAWS NOTHING UNTIL ITS READ ANSWERS SAYS WHICH WAY IT IS: its own
 * "Couldn't load…" line while the read waits offline, and the app's loading rows (one status, named
 * for what is loading) once a first read takes longer than a moment, never a can't-load line then.
 * One section per screen family, through the real screen and the app's own query client.
 *
 * FOUND ON THE NEW DESIGN'S SETTINGS: offline, these sections drew nothing at all, so "nothing here"
 * and "couldn't load" looked the same; their line waited for `error`, which a paused read never has.
 */
const SECTIONS: readonly {
  name: string;
  node: () => React.ReactNode;
  said: RegExp;
  loading: string;
}[] = [
  {
    name: "Admin, Artifacts: Working together",
    node: () => <ArtifactCollaborationSection />,
    said: /Couldn't load the artifact settings/,
    loading: "Loading the artifact settings",
  },
  {
    name: "A Bot's Connection: Use this OpenBot's models",
    node: () => <ModelGatewayRow agent={{ ...BOT, builtIn: false }} />,
    said: /Couldn't load whether this Bot uses OpenBot's models/,
    loading: "Loading whether this Bot uses OpenBot's models",
  },
  {
    name: "Chief of Staff settings: Apps it reads",
    node: () => <AppsSection off={null} />,
    said: /Couldn't load your connectors/,
    loading: "Loading your connectors",
  },
  {
    name: "Checks across Bots: Bots to include",
    node: () => <BotsToIncludePage />,
    said: /Couldn't load the Bots you use/,
    loading: "Loading the Bots you use",
  },
  {
    name: "Notifications: where one kind of update goes",
    node: () => <UpdateKindChannels kind="progress" />,
    said: /Couldn't load where your updates go/,
    loading: "Loading where your updates go",
  },
  {
    name: "Settings, Security: where you're signed in",
    node: () => <SessionsPage />,
    said: /Couldn't load where you're signed in/,
    loading: "Loading where you're signed in",
  },
  {
    name: "Admin, Network: what a policy would stop on recent page visits",
    node: () => (
      <AllowlistPreview
        candidate={{
          scopeKind: "organization",
          scopeId: "org-1",
          mode: "allow_all",
          rules: [],
          locked: false,
        }}
      />
    ),
    said: /Couldn't check recent page visits/,
    loading: "Checking recent page visits",
  },
  {
    name: "A Bot's page: its key",
    node: () => <BotKeyPage agentId={BOT.id} />,
    said: /Couldn't open this Bot/,
    loading: "Opening this Bot",
  },
  {
    name: "Chief of Staff: what it closed",
    node: () => <ClosedSection enabled />,
    said: /Couldn't load what it closed/,
    loading: "Loading what it closed",
  },
  {
    name: "Settings, Notifications: your devices",
    node: () => <NativeDevices />,
    said: /Couldn't load your devices/,
    loading: "Loading your devices",
  },
  {
    name: "Admin, Controls: a section that waits for the edition",
    node: () => (
      <ControlsSection title="Who can use it">
        {() => <p>Drawn once the edition is known</p>}
      </ControlsSection>
    ),
    said: /Couldn't load these settings/,
    loading: "Loading these settings",
  },
  {
    name: "Admin: a page for a team, while the edition is read",
    node: () => (
      <TeamPage description="Who can use what." title="Controls">
        <p>Drawn once the edition is known</p>
      </TeamPage>
    ),
    said: /Couldn't load this page/,
    loading: "Loading this page",
  },
];

for (const section of SECTIONS) {
  test(`offline: ${section.name} says it couldn't load, rather than nothing`, async () => {
    onlineManager.setOnline(false);
    const view = inRouter(section.node());
    const line = await view.findByText(section.said);
    expect(line.closest("[data-value-unknown]")?.getAttribute("role")).toBe(
      "alert",
    );
    expect(view.queryByRole("status", { name: section.loading })).toBeNull();
  });

  test(`slow first read: ${section.name} shows it is loading after a moment, not that it couldn't load`, async () => {
    holdReads = true;
    const view = inRouter(section.node());
    // Not at once: a read that answers quickly never flashes the placeholder.
    expect(view.queryByRole("status", { name: section.loading })).toBeNull();
    const loading = await view.findByRole("status", { name: section.loading });
    expect(loading.closest("[data-value-loading]")).not.toBeNull();
    expect(view.container.querySelector("[data-value-unknown]")).toBeNull();
  });
}

/*
 * A SUMMARY ROW NEVER SAYS A STAND-IN AS ITS VALUE. A Bot's Proactivity tab sums up whether it is
 * paused, who it reports to, its connectors and what it raised. Each is a read of its own: until it
 * answers, the row says loading, then couldn't load, never the default it would fall back on ("Reports
 * to your Chief of Staff", "Nothing it raised is waiting on you", a blank), which reads as the value.
 *
 * FOUND ON THE NEW DESIGN'S BOT PAGE: the rows showed their default descriptions until the real ones
 * loaded, and offline kept showing them, as a bare Off switch says Off.
 */
const NOW = new Date().toISOString();
const ITS_CHECK: ProactiveSetting = {
  id: "check-1",
  botId: BOT.id,
  conversationId: "own-inbox",
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  followsChiefOfStaff: false,
  nextRunAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: NOW,
  updatedAt: NOW,
};
const CHIEF: ChiefOfStaffAnswer = {
  chiefOfStaff: {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: NOW,
    lastRun: null,
    nextSweepAt: new Date(Date.now() + 3_600_000).toISOString(),
    intervalMinutes: 60,
    covered: 1,
    apps: 1,
    paused: false,
    hasLooked: true,
    builtIn: true,
  },
  off: null,
};

/** The tab as a person opens it with the Bot looking: its check is read, the rest is not yet. */
function proactivityTab() {
  queryClient.setQueryData(proactiveKeys.settings, {
    settings: [ITS_CHECK],
    allowed: true,
  });
  return inRouter(<ProactivityTab agent={BOT} />);
}

test("offline: a Bot's Proactivity summary says what it couldn't load, never a stand-in", async () => {
  onlineManager.setOnline(false);
  const view = proactivityTab();
  for (const said of [
    /Couldn't load whether this Bot is paused/,
    /Couldn't load who this Bot reports to/,
    /Couldn't load its connectors/,
  ]) {
    const line = await view.findByText(said);
    expect(line.closest("[data-value-unknown]")?.getAttribute("role")).toBe(
      "alert",
    );
  }
  expect(view.queryByText(/Nothing it raised is waiting on you/)).toBeNull();
  expect(view.queryByText(/None OpenBot can see|No connectors yet/)).toBeNull();
});

test("offline, with a Chief of Staff: who the Bot reports to says it couldn't load, not the default", async () => {
  queryClient.setQueryData(chiefOfStaffKeys.state, CHIEF);
  onlineManager.setOnline(false);
  const view = proactivityTab();
  const line = await view.findByText(/Couldn't load who this Bot reports to/);
  expect(line.closest("[data-value-unknown]")?.getAttribute("role")).toBe(
    "alert",
  );
  expect(view.queryByText(/Reaches you directly/)).toBeNull();
  expect(view.queryByText(/It tells you itself/)).toBeNull();
  expect(view.queryByText(/Nothing it raised is waiting on you/)).toBeNull();
});

test("slow first read: a Bot's Proactivity summary shows it is loading, not a stand-in", async () => {
  queryClient.setQueryData(chiefOfStaffKeys.state, CHIEF);
  holdReads = true;
  const view = proactivityTab();
  for (const loading of [
    "Loading whether this Bot is looking",
    "Loading who this Bot reports to",
    "Loading its connectors",
  ])
    expect(
      (await view.findByRole("status", { name: loading })).closest(
        "[data-value-loading]",
      ),
    ).not.toBeNull();
  expect(view.container.querySelector("[data-value-unknown]")).toBeNull();
  expect(view.queryByText(/Nothing it raised is waiting on you/)).toBeNull();
  expect(view.queryByText(/None OpenBot can see|No connectors yet/)).toBeNull();
});
