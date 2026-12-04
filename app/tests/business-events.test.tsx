import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UserPreferences } from "@openbot/shared/user-preferences";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { type ReactNode, StrictMode } from "react";
import { CloudSignIn } from "@/components/auth/cloud-sign-in";
import { BusinessLink } from "@/components/edition/business-link";
import { ForATeam } from "@/components/edition/for-a-team";
import {
  BusinessComputerLink,
  NavigationTarget,
  navigationRender,
  openTeamFeatures,
  TeamFeaturesDialog,
} from "@/components/edition/team-features-dialog";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { BusinessEventPlace } from "@/lib/api/generated/model";
import { getRecordBusinessEventMockHandler } from "@/lib/api/generated/product-events/product-events.msw";
import {
  RecordBusinessEventBody,
  RecordBusinessEventHeader,
} from "@/lib/api/generated/product-events/product-events.zod";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { navigationFor } from "@/lib/navigation";
import type { AppBusinessPlace } from "@/lib/openbot-for-business";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * OPENBOT FOR BUSINESS, OPENED AND BOOKED, COUNTED IN THE APP. Every entry to the OpenBot for
 * Business dialog tagged its calendar with where it was opened from, and Calendly kept the tag on a
 * booking, but nothing counted the opening, and the dialog's booked handler did nothing. Each
 * signed-in entry now sends one `opened` as it is pressed, and a call booked in the calendar sends
 * one `booked`, to `recordBusinessEvent`, by the place that opened it.
 *
 * Against the API's own contract: the requests are answered by the handler generated from
 * api/openapi.yaml, at the path and with the names the spec gives (`getRecordBusinessEventMockHandler`),
 * and every body is held to the spec's schema with nothing else allowed in it
 * (`RecordBusinessEventBody`, strict). Anything else the page asks for is a stray, and fails the test.
 */

/** One request the spec's handler answered: the organization in its path, its body and its key. */
type Sent = { organizationId: string; body: unknown; key: string | null };

const sent: Sent[] = [];
const strays: string[] = [];
/** What each request to the API was sent with, read on its way out: keepalive is not on the Request msw hands a handler. */
const inits: { url: string; keepalive: boolean | undefined }[] = [];

const server = setupServer(
  getRecordBusinessEventMockHandler(async ({ request, params }) => {
    sent.push({
      organizationId: params.organizationId,
      body: await request.json(),
      key: request.headers.get("Idempotency-Key"),
    });
  }),
  http.all("*", ({ request }) => {
    strays.push(`${request.method} ${new URL(request.url).pathname}`);
    return new HttpResponse(null, { status: 404 });
  }),
);

/** The spec's own path for the count, from its generated handler, for a test that answers it otherwise. */
const BUSINESS_EVENTS_PATH = getRecordBusinessEventMockHandler().info.path;

let realFetch: typeof fetch;

// The dialog's booking calendar keeps its address but never fetches it: no test reaches Calendly.
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://openbot.invalid/",
    settings: { navigation: { disableChildFrameNavigation: true } },
  });
  server.listen({ onUnhandledRequest: "error" });
  realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) => {
      inits.push({ url: String(input), keepalive: init?.keepalive });
      return realFetch(input, init);
    },
    { preconnect: realFetch.preconnect },
  );
});
beforeEach(() => {
  sent.length = 0;
  strays.length = 0;
  inits.length = 0;
  sessionStorage.clear();
});
afterEach(async () => {
  cleanup();
  await sentAll();
  server.resetHandlers();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  expect(strays).toEqual([]);
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * Long enough for any request the page started to have reached the server and been answered. A
 * count is sent as the entry is pressed, so a second one would be on its way by now.
 */
async function sentAll() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

/** The bodies sent, each held to the spec's schema with nothing else in it. */
function bodies() {
  return sent.map((request) =>
    RecordBusinessEventBody.strict().parse(request.body),
  );
}

/**
 * A signed-in person in the personal edition, whose answers every entry needs are already in, so
 * drawing one asks the server for nothing: the only requests are the counts.
 */
function signedIn() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "person-1",
    email: "person@example.test",
    name: "Person",
    role: "admin",
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: false,
    selfHostBanner: true,
    localEvaluation: true,
    edition: "personal",
    transcription: false,
    voice: false,
  });
  const preferences: UserPreferences = {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: false,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  };
  client.setQueryData(
    userPreferencesQueryOptions("person-1").queryKey,
    preferences,
  );
  return client;
}

/**
 * The signed-in layout's one dialog, beside the entry that opens it. `redraw` draws it again from
 * new elements, built afresh each time, as a parent's render would: handed the same element objects,
 * React could skip the render the test means to make.
 */
function draw(entry: () => ReactNode, { strict = false } = {}) {
  const client = signedIn();
  const tree = () => {
    const page = (
      <QueryClientProvider client={client}>
        {entry()}
        <TeamFeaturesDialog />
      </QueryClientProvider>
    );
    return strict ? <StrictMode>{page}</StrictMode> : page;
  };
  const view = render(tree());
  return Object.assign(view, { redraw: () => view.rerender(tree()) });
}

/** The account menu's OpenBot for Business entry, as the personal edition lists it. */
function accountMenuItem() {
  const item = navigationFor("admin", "personal").find(
    (entry) => entry.kind === "dialog",
  );
  if (!item) throw new Error("no OpenBot for Business entry");
  return item;
}

type SignedInPlace = Exclude<AppBusinessPlace, "sign_in">;

/**
 * Every entry in the signed-in app that opens the dialog (each caller of `openTeamFeatures`), with
 * the button somebody presses and the place it is counted by. The account menu's entry is drawn two
 * ways, as a component and as a menu item's `render`, and every skin goes through one of them.
 */
const ENTRIES: [
  string,
  { place: SignedInPlace; button: string; entry: () => ReactNode },
][] = [
  [
    "the account menu's entry, as a component",
    {
      place: "account_menu",
      button: "OpenBot for Business",
      entry: () => (
        <NavigationTarget item={accountMenuItem()}>
          {accountMenuItem().label}
        </NavigationTarget>
      ),
    },
  ],
  [
    "the account menu's entry, as a menu item's render",
    {
      place: "account_menu",
      button: "OpenBot for Business",
      entry: () =>
        navigationRender(accountMenuItem(), {
          children: accountMenuItem().label,
        }),
    },
  ],
  [
    "the home page's Meet OpenBot for Business",
    {
      place: "home",
      button: "Meet OpenBot for Business",
      entry: () => <BusinessLink />,
    },
  ],
  [
    "an Admin page that applies only to a team",
    {
      place: "admin",
      button: "Meet OpenBot for Business",
      entry: () => <ForATeam />,
    },
  ],
  [
    "a Bot's line about a computer of its own",
    {
      place: "computer_line",
      button: "Give each Bot its own computer with OpenBot for Business.",
      entry: () => <BusinessComputerLink />,
    },
  ],
  [
    "the self-hosting bar's Book a call",
    {
      place: "self_host_banner",
      button: "Book a call",
      entry: () => <SelfHostBanner />,
    },
  ],
];

/** The booking calendar's frame inside the dialog. */
function calendarFrame(view: ReturnType<typeof render>) {
  const frame = view.baseElement.querySelector<HTMLIFrameElement>(
    '[data-booking-calendar] iframe[title="Booking calendar"]',
  );
  if (!frame) throw new Error("no booking calendar");
  return frame;
}

/** The place the dialog's calendar is tagged with (`utm_content`), which Calendly keeps on a booking. */
function calendarPlace(view: ReturnType<typeof render>) {
  return new URL(calendarFrame(view).src).searchParams.get("utm_content");
}

/** A message to this window, as Calendly posts one: from `origin`, by `source`. */
function calendly(
  event: string,
  origin: string,
  source: MessageEventSource | null,
  payload: object = {},
) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { event, payload },
        origin,
        source,
      }),
    );
  });
}

/**
 * What `calendly.event_scheduled` carries, as Calendly documents it: the booked event and the
 * invitee, by their addresses in Calendly's API. Synthetic. The app reads only the message's
 * `event`, so nothing of it may reach a count.
 */
const SCHEDULED_PAYLOAD = {
  event: { uri: "https://api.calendly.test/scheduled_events/SYNTHETIC-EVENT" },
  invitee: {
    uri: "https://api.calendly.test/scheduled_events/SYNTHETIC-EVENT/invitees/SYNTHETIC-INVITEE",
  },
};

async function opened(view: ReturnType<typeof render>) {
  return view.findByRole("dialog", { name: "OpenBot for Business" });
}

describe("opening OpenBot for Business", () => {
  test.each(ENTRIES)(
    "%s sends one opened, by its place, at the spec's path, with keepalive and a key",
    async (_, { place, button, entry }) => {
      const view = draw(entry);
      expect(sent).toEqual([]);

      fireEvent.click(view.getByRole("button", { name: button }));

      await opened(view);
      await waitFor(() => expect(sent.length).toBe(1));
      await sentAll();
      expect(bodies()).toEqual([{ action: "opened", place, surface: "web" }]);
      expect(sent[0]?.organizationId).toBe("default");
      expect(
        RecordBusinessEventHeader.safeParse({
          "Idempotency-Key": sent[0]?.key,
        }).success,
      ).toBe(true);
      expect(
        inits
          .filter((init) => init.url.endsWith("/business-events"))
          .map((init) => init.keepalive),
      ).toEqual([true]);
    },
  );

  /*
   * The places the spec takes are exactly the ones the app counts: every signed-in entry above, and
   * onboarding's Book a demo step. OpenBot Cloud's sign-in screen is not one: nobody is signed in.
   */
  test("the spec's places are the app's signed-in ones, and no others", () => {
    const places: SignedInPlace[] = [
      ...new Set(ENTRIES.map(([, { place }]) => place)),
      "onboarding",
    ];
    expect(Object.values(BusinessEventPlace).sort()).toEqual(places.sort());
  });

  /*
   * In OpenBot Desktop's window, which is this web app, the same entry says `desktop`, by the same
   * test the app's other counts use (`desktopShell`).
   */
  test("in OpenBot Desktop's window the opening says desktop", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async () => null,
      transformCallback: () => 0,
    };
    const view = draw(() => <BusinessLink />);
    fireEvent.click(
      view.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(1));
    expect(bodies()).toEqual([
      { action: "opened", place: "home", surface: "desktop" },
    ]);
  });

  /*
   * The count goes to the organization the person is working in, by its id in the path, whichever
   * organization that is: the server counts it for the person.
   */
  test("it is counted in the organization the person is working in", async () => {
    setCurrentOrganization("org-acme");
    const view = draw(() => <BusinessComputerLink />);
    fireEvent.click(
      view.getByRole("button", {
        name: "Give each Bot its own computer with OpenBot for Business.",
      }),
    );
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(1));
    expect(sent.map((request) => request.organizationId)).toEqual(["org-acme"]);
  });

  /*
   * ONE OPENING, ONE COUNT. It is counted as the entry is pressed, not as the dialog draws, so
   * StrictMode's second run of every effect and a re-render send nothing more. Closed and opened
   * again is a new opening, counted by the entry that opened it.
   */
  test("under StrictMode one press sends one opened, and drawing again sends nothing", async () => {
    const view = draw(
      () => (
        <NavigationTarget item={accountMenuItem()}>
          {accountMenuItem().label}
        </NavigationTarget>
      ),
      { strict: true },
    );
    fireEvent.click(view.getByRole("button", { name: "OpenBot for Business" }));
    await opened(view);
    view.redraw();
    view.redraw();
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "account_menu", surface: "web" },
    ]);
  });

  test("closed and opened again is a second opening, by its own entry; opening it while it is open is not", async () => {
    const view = draw(() => (
      <>
        <BusinessLink />
        <ForATeam />
      </>
    ));
    const [home, admin] = view.getAllByRole("button", {
      name: "Meet OpenBot for Business",
    });
    if (!home || !admin) throw new Error("no entries");

    fireEvent.click(home);
    await opened(view);
    act(() => openTeamFeatures("computer_line"));
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    fireEvent.click(admin);
    await opened(view);

    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "home", surface: "web" },
      { action: "opened", place: "admin", surface: "web" },
    ]);
  });

  /*
   * THE OPENING'S PLACE HOLDS FOR THE DIALOG'S LIFE. Two entries reached before the dialog has
   * drawn (a second press handled before React commits the first) are one opening, by the first:
   * its count, the calendar's `utm_content` and a call booked in it all name that entry, never the
   * second. Closed and opened again from the other entry, all three name that one.
   */
  test("two entries reached before the dialog draws are one opening by the first: its count, the calendar's tag and a booking all name it; closed and opened again, all three name the new entry", async () => {
    const view = draw(() => (
      <>
        <BusinessLink />
        <ForATeam />
      </>
    ));
    const [home, admin] = view.getAllByRole("button", {
      name: "Meet OpenBot for Business",
    });
    if (!home || !admin) throw new Error("no entries");

    // One act: React draws nothing until both presses are handled.
    act(() => {
      fireEvent.click(home);
      fireEvent.click(admin);
    });
    await opened(view);
    calendly(
      "calendly.event_scheduled",
      "https://calendly.com",
      calendarFrame(view).contentWindow,
    );
    await waitFor(() => expect(sent.length).toBe(2));
    await sentAll();
    expect({ counts: bodies(), calendar: calendarPlace(view) }).toEqual({
      counts: [
        { action: "opened", place: "home", surface: "web" },
        { action: "booked", place: "home", surface: "web" },
      ],
      calendar: "home",
    });

    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    fireEvent.click(admin);
    await opened(view);
    calendly(
      "calendly.event_scheduled",
      "https://calendly.com",
      calendarFrame(view).contentWindow,
    );
    await waitFor(() => expect(sent.length).toBe(4));
    await sentAll();
    expect({
      counts: bodies().slice(2),
      calendar: calendarPlace(view),
    }).toEqual({
      counts: [
        { action: "opened", place: "admin", surface: "web" },
        { action: "booked", place: "admin", surface: "web" },
      ],
      calendar: "admin",
    });
  });
});

describe("a call booked in the dialog's calendar", () => {
  /*
   * Every signed-in entry, end to end: its opening, the place its calendar is tagged with and a call
   * booked in it name the same place. The booking's message carries what Calendly sends with it
   * (the event and the invitee), and the body sent is the three fields, with nothing of that in it.
   */
  test.each(ENTRIES)(
    "%s: opened, booked and the calendar's utm_content all name its place; Calendly's payload adds nothing to the body",
    async (_, { place, button, entry }) => {
      const view = draw(entry);
      fireEvent.click(view.getByRole("button", { name: button }));
      await opened(view);
      calendly(
        "calendly.event_scheduled",
        "https://calendly.com",
        calendarFrame(view).contentWindow,
        SCHEDULED_PAYLOAD,
      );
      await waitFor(() => expect(sent.length).toBe(2));
      await sentAll();
      expect({
        calendar: calendarPlace(view),
        bodies: sent.map((request) => request.body),
      }).toStrictEqual({
        calendar: place,
        bodies: [
          { action: "opened", place, surface: "web" },
          { action: "booked", place, surface: "web" },
        ],
      });
    },
  );

  /*
   * Calendly says a call was booked by posting `calendly.event_scheduled` to this window. Only its
   * own origin, from this calendar's frame, is believed: the same message from another site, from
   * the page itself or from another frame counts nothing, and neither does any other message.
   */
  test("sends one booked, by the entry that opened it; a message from another origin or frame sends nothing", async () => {
    const view = draw(() => <SelfHostBanner />);
    fireEvent.click(view.getByRole("button", { name: "Book a call" }));
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(1));
    const frame = calendarFrame(view);
    const other = document.createElement("iframe");
    document.body.append(other);

    calendly(
      "calendly.event_scheduled",
      "https://example.com",
      frame.contentWindow,
    );
    calendly("calendly.event_scheduled", "https://calendly.com", window);
    calendly(
      "calendly.event_scheduled",
      "https://calendly.com",
      other.contentWindow,
    );
    calendly(
      "calendly.event_type_viewed",
      "https://calendly.com",
      frame.contentWindow,
    );
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "self_host_banner", surface: "web" },
    ]);

    calendly(
      "calendly.event_scheduled",
      "https://calendly.com",
      frame.contentWindow,
    );
    await waitFor(() => expect(sent.length).toBe(2));
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "self_host_banner", surface: "web" },
      { action: "booked", place: "self_host_banner", surface: "web" },
    ]);
    other.remove();
  });

  test("under StrictMode one booking sends one booked", async () => {
    const view = draw(() => <ForATeam />, { strict: true });
    fireEvent.click(
      view.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    view.redraw();
    calendly(
      "calendly.event_scheduled",
      "https://calendly.com",
      calendarFrame(view).contentWindow,
    );
    await waitFor(() => expect(sent.length).toBe(2));
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "admin", surface: "web" },
      { action: "booked", place: "admin", surface: "web" },
    ]);
  });

  /*
   * Signing out takes the signed-in layout away, and the dialog with it: it closes, and its calendar
   * stops listening, so a booking said after that is not counted against anybody. Signed in again,
   * the next opening is counted as a new one.
   */
  test("signing out with it open closes it; a booking said after that sends nothing, and the next opening is counted", async () => {
    const first = draw(() => <BusinessLink />);
    fireEvent.click(
      first.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(first);
    await waitFor(() => expect(sent.length).toBe(1));
    const frameWindow = calendarFrame(first).contentWindow;

    first.unmount();
    calendly("calendly.event_scheduled", "https://calendly.com", frameWindow);
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "home", surface: "web" },
    ]);

    const again = draw(() => <BusinessLink />);
    expect(again.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      again.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(again);
    await waitFor(() => expect(sent.length).toBe(2));
  });

  /*
   * Working in another organization builds the signed-in layout again: routes/_authed.tsx mounts
   * the dialog inside `OrganizationBoundary`, which is keyed by the organization. A switch with the
   * dialog open closes it, and nothing of it is drawn again in the new organization: no dialog, open
   * or closing, and no calendar. So a booking said by any calendar frame after the switch, the old
   * one or another, is counted in neither organization. The next opening is counted in the new one.
   */
  test("switching organization with it open closes it and draws no dialog or calendar in the new one; a booking said by any calendar after that sends nothing, and the next opening is counted in the new organization", async () => {
    const client = signedIn();
    const root = createRootRoute({
      component: () => (
        <OrganizationBoundary>
          <BusinessLink />
          <TeamFeaturesDialog />
        </OrganizationBoundary>
      ),
    });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await view.findByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(1));
    const oldFrame = calendarFrame(view).contentWindow;

    act(() => setCurrentOrganization("org-second"));
    await sentAll();
    // Every frame on the page now, and the old calendar's, each says a call was booked.
    const frames = [
      oldFrame,
      ...Array.from(
        document.querySelectorAll("iframe"),
        (frame) => frame.contentWindow,
      ),
    ];
    for (const frame of frames)
      calendly(
        "calendly.event_scheduled",
        "https://calendly.com",
        frame,
        SCHEDULED_PAYLOAD,
      );
    await sentAll();
    expect({
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      calendars: document.querySelectorAll("[data-booking-calendar] iframe")
        .length,
      sent: sent.map((request) => [request.organizationId, request.body]),
    }).toEqual({
      dialogs: 0,
      calendars: 0,
      sent: [["default", { action: "opened", place: "home", surface: "web" }]],
    });

    fireEvent.click(
      await view.findByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(2));
    await sentAll();
    expect(
      sent.map((request) => [request.organizationId, request.body]),
    ).toEqual([
      ["default", { action: "opened", place: "home", surface: "web" }],
      ["org-second", { action: "opened", place: "home", surface: "web" }],
    ]);
  });

  /*
   * Only a real change of organization closes it. Told the organization it is already in, the dialog
   * stays open; the organization becoming known, as signing in makes it, opens nothing, and the next
   * opening is counted there.
   */
  test("the same organization again leaves the dialog open; the organization becoming known leaves it closed, and the next opening is counted there", async () => {
    const view = draw(() => <BusinessLink />);
    fireEvent.click(
      view.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    act(() => setCurrentOrganization("default"));
    await sentAll();
    expect(
      view.getByRole("dialog", { name: "OpenBot for Business" }),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

    act(() => setCurrentOrganization(undefined));
    act(() => setCurrentOrganization("default"));
    await sentAll();
    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await opened(view);
    await waitFor(() => expect(sent.length).toBe(2));
    await sentAll();
    expect(sent.map((request) => request.organizationId)).toEqual([
      "default",
      "default",
    ]);
  });

  /*
   * A calendar that can't load gives way to Book a demo, which opens the business page in the
   * browser. The opening was counted; a booking made on that page is not one OpenBot hears of.
   */
  test("a calendar that can't load counted the opening, and nothing more", async () => {
    const view = draw(() => <BusinessComputerLink />);
    fireEvent.click(
      view.getByRole("button", {
        name: "Give each Bot its own computer with OpenBot for Business.",
      }),
    );
    await opened(view);
    fireEvent.error(calendarFrame(view));
    expect(await view.findByRole("link", { name: "Book a demo" })).toBeTruthy();
    await sentAll();
    expect(bodies()).toEqual([
      { action: "opened", place: "computer_line", surface: "web" },
    ]);
  });
});

/*
 * OpenBot Cloud's sign-in screen has an OpenBot for Business row of its own, which opens the same
 * dialog over the sign-in screen. Nobody is signed in there, and the count is a signed-in person's,
 * in their organization, so nothing is sent from it: not on opening, not for a booking. Its booking
 * still carries `utm_content=sign_in`, which Calendly keeps.
 */
test("OpenBot Cloud's sign-in screen sends nothing, on opening or for a booking", async () => {
  const view = render(<CloudSignIn />);
  fireEvent.click(view.getByRole("button", { name: /OpenBot for Business/ }));
  await opened(view);
  const frame = calendarFrame(view);
  expect(new URL(frame.src).searchParams.get("utm_content")).toBe("sign_in");

  calendly(
    "calendly.event_scheduled",
    "https://calendly.com",
    frame.contentWindow,
  );
  await sentAll();
  expect(sent).toEqual([]);
  expect(inits.filter((init) => init.url.endsWith("/business-events"))).toEqual(
    [],
  );
});

/*
 * A count is best effort. The dialog opens, draws its calendar and takes a booking whatever the
 * server does with the count: refuses it, answers from a release without it (404), breaks, or never
 * answers at all. The app says so in the console and nothing on screen.
 */
describe("a count that does not arrive", () => {
  test.each([
    [
      "the server refuses it",
      () => HttpResponse.json({ error: "Invalid" }, { status: 400 }),
    ],
    [
      "a server without it answers 404",
      () => new HttpResponse(null, { status: 404 }),
    ],
    [
      "the server breaks",
      () => HttpResponse.json({ error: "down" }, { status: 503 }),
    ],
  ])(
    "%s: the dialog opens, the calendar is there, and a booking still goes through",
    async (_, answer) => {
      const warned = spyOn(console, "warn").mockImplementation(() => {});
      try {
        let asked = 0;
        server.use(
          http.post(BUSINESS_EVENTS_PATH, () => {
            asked += 1;
            return answer();
          }),
        );
        const view = draw(() => <BusinessLink />);
        fireEvent.click(
          view.getByRole("button", { name: "Meet OpenBot for Business" }),
        );
        await opened(view);
        calendly(
          "calendly.event_scheduled",
          "https://calendly.com",
          calendarFrame(view).contentWindow,
        );
        await waitFor(() => expect(asked).toBe(2));
        await sentAll();
        expect(calendarFrame(view)).toBeTruthy();
        expect(
          view.getByRole("dialog", { name: "OpenBot for Business" }),
        ).toBeTruthy();
        expect(warned.mock.calls.map((call) => call[0])).toEqual([
          "OpenBot for Business telemetry was not accepted.",
          "OpenBot for Business telemetry was not accepted.",
        ]);
      } finally {
        warned.mockRestore();
      }
    },
  );

  test("no answer at all: the dialog is the same, and the page says only that it could not be delivered", async () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      server.use(http.post(BUSINESS_EVENTS_PATH, () => HttpResponse.error()));
      const view = draw(() => <BusinessLink />);
      fireEvent.click(
        view.getByRole("button", { name: "Meet OpenBot for Business" }),
      );
      await opened(view);
      await waitFor(() =>
        expect(warned.mock.calls.map((call) => call[0])).toEqual([
          "OpenBot for Business telemetry could not be delivered.",
        ]),
      );
      expect(calendarFrame(view)).toBeTruthy();
    } finally {
      warned.mockRestore();
    }
  });

  test("the dialog never waits for the count", async () => {
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let asked = 0;
    server.use(
      http.post(BUSINESS_EVENTS_PATH, async () => {
        asked += 1;
        await answered;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const view = draw(() => <BusinessLink />);
    fireEvent.click(
      view.getByRole("button", { name: "Meet OpenBot for Business" }),
    );
    await waitFor(() => expect(asked).toBe(1));
    expect(await opened(view)).toBeTruthy();
    expect(calendarFrame(view)).toBeTruthy();
    answer();
  });
});
