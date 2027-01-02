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
import { BotSectionPage } from "@/components/bot-settings/bot-pages";
import { NotificationsChecksRows } from "@/components/checks-across-bots/notifications-rows";
import { CheckInsSection } from "@/components/settings/check-ins";
import { ConversationListRows } from "@/components/settings/message-list-preference";
import type { AgentProfile } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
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

beforeEach(() => {
  preferencesAsked = 0;
  preferencesAnswer = () =>
    Response.json({ error: "Storage down" }, { status: 500 });
  global.fetch = (async (input: RequestInfo | URL) => {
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
