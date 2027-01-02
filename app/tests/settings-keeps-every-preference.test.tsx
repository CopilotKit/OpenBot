import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  DEFAULT_USER_PREFERENCES,
  type UserPreferences,
} from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { drawsBotLine } from "@/components/redesign-shell/subthread-list/row";
import { GeneralRows } from "@/components/settings-frame/general-rows";
import { ThemeProvider } from "@/components/theme-provider";
import { authKeys } from "@/lib/auth/queries";
import { CONVERSATION_VIEW_STORAGE_KEY } from "@/lib/settings/conversation-view";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY PREFERENCE TODAY'S SETTINGS OFFERS HAS A ROW IN THE NEW DESIGN'S.
 *
 * The new design drew General as a new branch of the page, and the Skin picker and the conversation
 * list's choices stayed behind in the old branch, which nobody in the new design sees: a person kept
 * whatever they had chosen and had no way to change it. Every preference the account keeps, and every
 * one this browser keeps, is named here with the row that changes it on the new General
 * (`data-pref`), or with the one place it is answered instead. A preference added to the account
 * without a home here fails the first test; a row the new General stops drawing fails the second.
 */

type Home = { row: string } | { elsewhere: string };

/** What the person chooses: the preferences less the ones only the server writes. */
type Chosen = Exclude<
  keyof UserPreferences,
  "starterTourChannelId" | "profileNameSet" | "noticesDue"
>;

const ACCOUNT_HOMES = {
  skin: { row: "skin" },
  messageListEmphasis: { row: "message-list-emphasis" },
  proactive: {
    elsewhere:
      "Notifications: Proactivity, the switch for all of a person's Bots",
  },
  modelPicker: {
    elsewhere: "the model picker in the message box, where models are chosen",
  },
  narration: {
    elsewhere: "asked on the Browser page before a person's first recording",
  },
  selfHostBannerDismissed: {
    elsewhere: "the self-hosting banner's own close button",
  },
  dismissedNotices: { elsewhere: "each notice's own answer" },
} satisfies Record<Chosen, Home>;

/** What this browser alone keeps: light or dark, and the conversation list's shape. */
const BROWSER_HOMES = {
  theme: { row: "appearance" },
  conversationView: { row: "conversation-list" },
} satisfies Record<string, Home>;

const alice = {
  id: "alice",
  name: "Alice Park",
  email: "alice@example.com",
  role: "user" as const,
  onboarding: null,
};

const saved: UserPreferences = {
  ...DEFAULT_USER_PREFERENCES,
  selfHostBannerDismissed: true,
};

const originalFetch = globalThis.fetch;
let sent: { method: string; path: string; body: unknown }[];

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});
beforeEach(() => {
  sent = [];
  // The new design is drawn: `data-redesign` on the page, as its frame marks it.
  document.documentElement.dataset.redesign = "";
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      const method = init?.method ?? "GET";
      if (path === PREFERENCES_PATH && method === "GET")
        return preferencesResponse({ preferences: saved });
      if (path === PREFERENCES_PATH && method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        sent.push({ method, path, body });
        return preferencesResponse({ preferences: { ...saved, ...body } });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  queryClient.setQueryData(authKeys.currentUser(), alice);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.clear();
  delete document.documentElement.dataset.redesign;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** The new design's General, as Settings draws it. */
function drawGeneral() {
  const root = createRootRoute({
    component: () => (
      <ThemeProvider>
        <GeneralRows />
      </ThemeProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

test("every preference the account keeps has a home in the new design", () => {
  expect(Object.keys(ACCOUNT_HOMES).sort()).toEqual(
    Object.keys(DEFAULT_USER_PREFERENCES).sort(),
  );
});

test("the new design's General draws a row for every preference it is the home of", async () => {
  // Detailed, so the one row only Detailed asks for is drawn too.
  window.localStorage.setItem(CONVERSATION_VIEW_STORAGE_KEY, "detailed");
  const { view } = drawGeneral();
  await view.findByRole("group", { name: "Appearance" });
  const rows = [
    ...Object.values(ACCOUNT_HOMES),
    ...Object.values(BROWSER_HOMES),
  ].flatMap((home) => ("row" in home ? [home.row] : []));
  await waitFor(() =>
    expect(
      rows.filter(
        (row) =>
          document.querySelector(`[data-slot=item][data-pref="${row}"]`) ===
          null,
      ),
    ).toEqual([]),
  );
});

test("General changes the skin and the conversation list the way today's did", async () => {
  const { view, user } = drawGeneral();
  const skin = await view.findByRole("combobox", { name: "Skin" });
  await waitFor(() => expect(skin.getAttribute("data-disabled")).toBeNull());

  // Compact, where everybody starts: no emphasis to choose.
  const list = within(view.getByRole("group", { name: "Conversation list" }));
  expect(
    list.getByRole("button", { name: "Compact" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    view.queryByRole("combobox", { name: "Message list emphasis" }),
  ).toBeNull();

  // Detailed, kept by this browser, asks which line stands out.
  await user.click(list.getByRole("button", { name: "Detailed" }));
  expect(window.localStorage.getItem(CONVERSATION_VIEW_STORAGE_KEY)).toBe(
    "detailed",
  );
  const emphasis = await view.findByRole("combobox", {
    name: "Message list emphasis",
  });
  await waitFor(() =>
    expect(emphasis.getAttribute("data-disabled")).toBeNull(),
  );
  await user.click(emphasis);
  await user.click(await view.findByRole("option", { name: "Bot name" }));
  // Saved on the account, through the same request today's General sends.
  await waitFor(() =>
    expect(sent).toEqual([
      {
        method: "PATCH",
        path: PREFERENCES_PATH,
        body: { messageListEmphasis: "agent" },
      },
    ]),
  );
});

test("the list draws each subthread's Bot under its title at Home under Detailed, and on a phone", () => {
  // A desktop's Home: the design's one-line row until the person chooses Detailed.
  expect(drawsBotLine({ home: true, phone: false, view: "compact" })).toBe(
    false,
  );
  expect(drawsBotLine({ home: true, phone: false, view: "detailed" })).toBe(
    true,
  );
  // A phone's All Bots always draws both lines, as the design's does.
  expect(drawsBotLine({ home: true, phone: true, view: "compact" })).toBe(true);
  // A Bot's own list is named by its Bot already.
  expect(drawsBotLine({ home: false, phone: false, view: "detailed" })).toBe(
    false,
  );
  expect(drawsBotLine({ home: false, phone: true, view: "detailed" })).toBe(
    false,
  );
});
