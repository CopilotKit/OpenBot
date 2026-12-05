import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  NavigationTarget,
  openTeamFeatures,
  TEAM_FEATURE_GROUPS,
  TEAM_FEATURES,
  TeamFeaturesDialog,
} from "@/components/edition/team-features-dialog";
import { BOOKING_CALENDAR_TIMEOUT_MS } from "@/components/onboarding/booking-calendar";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { navigationFor } from "@/lib/navigation";
import type { AppBusinessPlace } from "@/lib/openbot-for-business";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { settleReactWork } from "./settle-react-work";

// The booking calendar's frame keeps its address but never fetches it: no test reaches Calendly.
beforeAll(() =>
  GlobalRegistrator.register({
    settings: { navigation: { disableChildFrameNavigation: true } },
  }),
);
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The booking calendar's frame inside the dialog. */
function calendarFrame(dialog: HTMLElement) {
  return dialog.querySelector<HTMLIFrameElement>(
    '[data-booking-calendar] iframe[title="Booking calendar"]',
  );
}

describe("the team features dialog", () => {
  /*
   * The OpenBot for Business page in the app: its name, then the list, where it runs first, and
   * the calendar to book a demo right there. Where it runs was a big line under the name, which
   * somebody looking down the list for their own VPC skipped. It never sends anybody to the
   * website while the calendar is there to book in.
   */
  test("says where it runs first in its list, lists every feature, and embeds the booking calendar", async () => {
    const view = render(<TeamFeaturesDialog />);
    expect(view.queryByRole("dialog")).toBeNull();
    act(() => openTeamFeatures("account_menu"));
    const dialog = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    const items = [...dialog.querySelectorAll("li")].map(
      (item) => item.textContent,
    );
    // Every OpenBot carries the trademark sign, after OpenBot.
    expect(items[0]).toBe(
      "Deploy in your own VPC on AWS, Azure or GCP, on-prem, or on OpenBot™ Cloud",
    );
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("OpenBot™ for Business");
    expect(dialog.textContent).not.toMatch(/OpenBot(?!™)/);
    // Nothing between the name and the list: no big line it could hide behind.
    expect(dialog.getAttribute("aria-describedby")).toBeNull();
    for (const feature of TEAM_FEATURES) {
      expect(dialog.textContent?.replaceAll("™", "")).toContain(feature.title);
    }
    expect(view.getByRole("heading", { name: "Book a demo" })).toBeTruthy();
    const frame = calendarFrame(dialog);
    expect(frame?.getAttribute("src")).toStartWith(
      "https://calendly.com/d/dwfr-k64-8d2/openbot-for-business?",
    );
    expect(view.queryAllByRole("link")).toEqual([]);
    expect(view.queryByText("Talk to us")).toBeNull();
    expect(
      view.queryAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Close"]);
  });

  test("a calendar that can't load gives way to Book a demo, which opens the business page in a new tab", async () => {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures("account_menu"));
    const dialog = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    const frame = calendarFrame(dialog);
    if (!frame) throw new Error("no booking calendar");

    fireEvent.error(frame);

    expect(
      await view.findByText(
        "Couldn't load the calendar. Book a demo opens it in your browser.",
      ),
    ).toBeTruthy();
    expect(calendarFrame(dialog)).toBeNull();
    const link = view.getByRole("link", { name: "Book a demo" });
    expect(link.getAttribute("href")).toBe("https://open.bot/business");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  /*
   * Every line is a claim about what OpenBot for Business does, so the list is pinned word for
   * word: a line changes here, on purpose, or not at all. "Policies in plain English, tested on past
   * activity" stands for the describe-in-words screens (boundaries, team approval rules, auto-review
   * guidance, permissions, the network allowlist, one Bot's app actions), each of which replays what
   * it wrote over recorded activity before it is saved.
   */
  test("says exactly these things, in these groups", () => {
    expect(
      TEAM_FEATURE_GROUPS.map((group) => [
        group.title,
        group.features.map((feature) => feature.title),
      ]),
    ).toEqual([
      [
        "For your whole organization",
        [
          "Deploy in your own VPC on AWS, Azure or GCP, on-prem, or on OpenBot Cloud",
          "Sign-in with Google, Microsoft or custom SSO",
          "People, roles and admins",
          "Bots shared with your whole organization",
          "Learning shared across your organization",
          "Deploy custom agents built with any agent stack, or bring your own custom harness, with a great user experience and governance",
        ],
      ],
      [
        "Where your Bots work",
        ["Bots in Slack and Microsoft Teams", "A computer for each Bot"],
      ],
      [
        "In control",
        [
          "Top-to-bottom enterprise governance",
          "A full audit trail, with export",
          "Controls over models, apps and networks",
          "Rules every Bot follows",
          "Policies in plain English, tested on past activity",
        ],
      ],
    ]);
  });

  /*
   * On a phone the calendar sits below the list, out of view, and a browser holds back a frame out
   * of view, so Calendly says nothing until somebody scrolls to it. The wait for it used to start on
   * opening, so somebody still reading the list was told the calendar couldn't load.
   */
  test("the calendar's wait for Calendly starts once it is on screen, not on opening", async () => {
    const observers: {
      callback: IntersectionObserverCallback;
      target?: Element;
    }[] = [];
    const realObserver = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      private readonly entry: (typeof observers)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
    const waits: (() => void)[] = [];
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: () => void, delay?: number) => {
      if (delay === BOOKING_CALENDAR_TIMEOUT_MS) {
        waits.push(handler);
        return 0;
      }
      return realSetTimeout(handler, delay);
    }) as typeof setTimeout;
    try {
      const view = render(<TeamFeaturesDialog />);
      act(() => openTeamFeatures("account_menu"));
      const dialog = await view.findByRole("dialog", {
        name: "OpenBot for Business",
      });
      const frame = calendarFrame(dialog);
      const watching = observers.find((entry) => entry.target === frame);
      if (!watching) throw new Error("the calendar is not watched for view");
      expect(waits).toEqual([]);

      act(() =>
        watching.callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        ),
      );
      expect(waits.length).toBe(1);

      // Still nothing from Calendly once it has been on screen that long: the fallback.
      act(() => waits[0]?.());
      expect(
        await view.findByRole("link", { name: "Book a demo" }),
      ).toBeTruthy();
    } finally {
      globalThis.IntersectionObserver = realObserver;
      globalThis.setTimeout = realSetTimeout;
    }
  });

  test("opens at its title, with focus on the column that holds it", async () => {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures("account_menu"));
    const dialog = await view.findByRole("dialog");
    const title = view.getByRole("heading", { name: "OpenBot for Business" });
    // Base UI moves focus on the next frame; wait for it to land somewhere inside the dialog.
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    expect(document.activeElement?.contains(title)).toBe(true);
    expect(view.getByRole("button", { name: "Close" })).not.toBe(
      document.activeElement,
    );
  });

  /*
   * OpenBot Cloud's sign-in screen opens it as Self-hosted OpenBot, beside OpenBot Cloud as the
   * other choice: its own name, a line saying where it runs, each group in its one sentence beside
   * its icon (not the full list, so the column stays calm), the guide to set it up yourself, and
   * the same calendar, tagged with the screen, offered for a demo or an onboarding session.
   */
  test("opened as Self-hosted OpenBot, says where it runs, links the guide to set it up, and keeps the calendar", async () => {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures("sign_in", "self-hosted"));
    const dialog = await view.findByRole("dialog", {
      name: "Self-hosted OpenBot for Business",
    });
    // Its name, with the sign after OpenBot; and OpenBot Cloud, the other choice, is not in it.
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("Self-hosted OpenBot™ for Business");
    expect(dialog.textContent).not.toMatch(/OpenBot™? Cloud/);
    const line = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(line?.textContent).toBe(
      "Run it in your own cloud or on-prem, on AWS, Azure, Google Cloud or Kubernetes.",
    );
    const setUp = view.getByRole("link", { name: "Set it up yourself" });
    expect(view.getAllByRole("link")).toEqual([setUp]);
    expect(setUp.getAttribute("href")).toBe(
      "https://open.bot/resources/enterprise-agent-guide",
    );
    expect(setUp.getAttribute("target")).toBe("_blank");
    expect(setUp.getAttribute("rel")).toBe("noopener noreferrer");
    // Each group as its one sentence, beside its icon: three rows, not the full list.
    expect(dialog.querySelectorAll("li")).toHaveLength(3);
    expect(
      view.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "For your whole organization",
      "Where your Bots work",
      "In control",
      "Book a demo or an onboarding session",
    ]);
    expect(dialog.textContent).toContain(
      "Your Bots work in Slack and Microsoft Teams, each on a computer of its own.",
    );
    expect(dialog.textContent).toContain(
      "Pick a time with one of our engineers.",
    );
    const frame = calendarFrame(dialog);
    expect(
      new URL(frame?.getAttribute("src") ?? "").searchParams.get("utm_content"),
    ).toBe("sign_in");
  });

  // Closed and opened again from any other entry, it is OpenBot for Business again.
  test("opened again from another entry after Self-hosted OpenBot, it is OpenBot for Business", async () => {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures("sign_in", "self-hosted"));
    await view.findByRole("dialog", {
      name: "Self-hosted OpenBot for Business",
    });
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    act(() => openTeamFeatures("account_menu"));
    const dialog = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    expect(view.queryAllByRole("link")).toEqual([]);
    expect(view.getByRole("heading", { name: "Book a demo" })).toBeTruthy();
    expect(dialog.querySelector("li")?.textContent).toBe(
      "Deploy in your own VPC on AWS, Azure or GCP, on-prem, or on OpenBot™ Cloud",
    );
  });
});

/*
 * A call booked inside OpenBot arrived with nothing to say which screen it came from. The calendar
 * now carries the entry that opened the dialog as `utm_content`, which Calendly keeps on the
 * booking, beside the source and medium it already had.
 */
describe("where OpenBot for Business was opened from", () => {
  async function tagFrom(place: AppBusinessPlace) {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures(place));
    const dialog = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    const src = new URL(calendarFrame(dialog)?.getAttribute("src") ?? "");
    return { view, src };
  }

  test("tags the calendar with the entry that opened it", async () => {
    for (const place of [
      "home",
      "admin",
      "computer_line",
      "self_host_banner",
      "sign_in",
    ] as const) {
      const { view, src } = await tagFrom(place);
      expect(src.searchParams.get("utm_source")).toBe("openbot_app");
      expect(src.searchParams.get("utm_medium")).toBe("in_app");
      expect(src.searchParams.get("utm_content")).toBe(place);
      fireEvent.click(view.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
      cleanup();
    }
  });

  // Closed and opened again from another entry: the calendar is drawn afresh with that entry.
  test("closed and opened again from another entry, the calendar is that entry's", async () => {
    const view = render(<TeamFeaturesDialog />);
    act(() => openTeamFeatures("home"));
    const first = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    expect(
      new URL(calendarFrame(first)?.getAttribute("src") ?? "").searchParams.get(
        "utm_content",
      ),
    ).toBe("home");
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    act(() => openTeamFeatures("admin"));
    const again = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    await waitFor(() =>
      expect(
        new URL(
          calendarFrame(again)?.getAttribute("src") ?? "",
        ).searchParams.get("utm_content"),
      ).toBe("admin"),
    );
  });

  test("the account menu's entry opens it as the account menu", async () => {
    const item = navigationFor("user", "personal").find(
      (entry) => entry.kind === "dialog",
    );
    if (!item) throw new Error("no OpenBot for Business entry");
    const view = render(
      <>
        <NavigationTarget item={item}>{item.label}</NavigationTarget>
        <TeamFeaturesDialog />
      </>,
    );
    fireEvent.click(view.getByRole("button", { name: item.label }));
    const dialog = await view.findByRole("dialog", {
      name: "OpenBot for Business",
    });
    expect(
      new URL(
        calendarFrame(dialog)?.getAttribute("src") ?? "",
      ).searchParams.get("utm_content"),
    ).toBe("account_menu");
  });
});

describe("Admin's guard, in both editions", () => {
  type BeforeLoad = (input: {
    context: { queryClient: QueryClient };
    location: { pathname: string };
  }) => Promise<unknown>;
  const beforeLoad = AdminRoute.options.beforeLoad as unknown as BeforeLoad;

  function clientFor(edition: "team" | "personal", role: "admin" | "user") {
    const client = new QueryClient();
    client.setQueryData(authKeys.currentUser(), {
      id: "u1",
      email: "me@example.test",
      name: "Me",
      role,
    });
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: edition === "personal",
      edition,
    });
    return client;
  }

  async function outcome(
    edition: "team" | "personal",
    role: "admin" | "user",
    pathname: string,
  ) {
    try {
      await beforeLoad({
        context: { queryClient: clientFor(edition, role) },
        location: { pathname },
      });
      return "open";
    } catch (thrown) {
      if (!isRedirect(thrown)) throw thrown;
      return thrown.options.href ?? thrown.options.to;
    }
  }

  const ADMIN_PAGES = [
    "/admin",
    "/admin/plugins",
    "/admin/plugins/notion/tools/search",
    "/admin/skills",
    "/admin/credentials/new",
    "/admin/computers",
    "/admin/audit",
    "/admin/people",
    "/admin/permissions",
    "/admin/identity-providers",
  ];

  test.each(ADMIN_PAGES)(
    "the personal edition's one person opens %s where it is",
    async (pathname) => {
      expect(await outcome("personal", "admin", pathname)).toBe("open");
    },
  );

  test("the team edition's admin opens Admin", async () => {
    expect(await outcome("team", "admin", "/admin/people")).toBe("open");
  });

  test("anybody who isn't an admin is sent home, in either edition", async () => {
    expect(await outcome("team", "user", "/admin/people")).toBe("/");
    expect(await outcome("team", "user", "/admin")).toBe("/");
    expect(await outcome("personal", "user", "/admin")).toBe("/");
  });
});
