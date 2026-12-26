/**
 * The license of an OpenBot a company runs itself, told to its admins: the bar at the top of OpenBot,
 * Admin's License page, and asking for more time from either. The components, their queries and their
 * mutation are the real ones, and the server is the API spec's own mock (`licence.msw.ts`), so every
 * request goes through the generated client. OpenBot Desktop's own license keeps its tests in
 * licence-banner.test.tsx.
 *
 * What stopped a customer's trial was nobody being told: a license ended, OpenBot was restarted, and
 * it didn't start. So the matrix here is about who is told, and from when: the server's `warnFrom`,
 * which knows a key issued for 30 days at a time from one issued for a year, and two weeks before the
 * end (a trial at once) from a server older than it. Either is still told once it has ended, and a
 * kind this app has never heard of reads as paid. And who is never told, or asked about: a member,
 * OpenBot Cloud, a server without the license at all.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { useAdminSections } from "@/components/admin/admin-sections";
import { LicenceBanner } from "@/components/layout/licence-banner";
import type { Licence } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { LicensePage } from "@/routes/_authed/admin/license";
import { personBody } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

const NOW = new Date(2026, 11, 22, 12).getTime();
const DAY = 24 * 60 * 60 * 1000;
const API = "*/api/v2/organizations/:organizationId";

/** What the server answers, changed by each test. */
let role: "admin" | "member";
/** The deployment's `licenceStatus`; undefined is a server older than the field. */
let licenceStatus: boolean | undefined;
let licence: Licence;
/** What the runtime's `info` says of the license, which CopilotKit's own provider reads. */
let runtimeLicence: string;
let personId: string;
/** What the extension request is answered with; undefined is sent. */
let refusal: { status: number; code: string; detail: string } | undefined;
let reads: number;
let requests: { body: unknown; key: string | null }[];

const at = (days: number) => new Date(NOW + days * DAY).toISOString();

/** A license that ends in this many days, and that the server says to warn of since yesterday. */
function endsIn(
  days: number,
  kind = "trial",
  over: Partial<Licence> = {},
): Licence {
  return {
    kind,
    expiresAt: at(days),
    daysLeft: Math.max(0, Math.floor(days)),
    warnFrom: at(-1),
    sharingRequired: kind === "trial",
    canRequestMoreTime: kind !== "evaluation",
    ...over,
  } as Licence;
}

/** The same from a server older than `warnFrom`, which leaves it out. */
function unsaid(days: number, kind = "trial"): Licence {
  const { warnFrom: _, ...older } = endsIn(days, kind);
  return older;
}

const MINUTE = 1 / (24 * 60);

const server = setupServer(
  http.get(`${API}/people/me`, () =>
    HttpResponse.json({
      person: personBody({
        id: personId,
        name: "Priya Nair",
        email: "priya.nair@northwind.example",
        role,
      }),
      openbotVersion: "v1.3.3",
    }),
  ),
  http.get(`${API}/deployment`, () =>
    HttpResponse.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ...(licenceStatus === undefined ? {} : { licenceStatus }),
    }),
  ),
  http.get(`${API}/licence`, () => {
    reads += 1;
    return HttpResponse.json(licence);
  }),
  http.post(`${API}/licence/extension-requests`, async ({ request }) => {
    requests.push({
      body: await request.json(),
      key: request.headers.get("Idempotency-Key"),
    });
    return refusal
      ? HttpResponse.json(
          {
            type: "about:blank",
            title: "Refused",
            category: "unavailable",
            retryable: false,
            requestId: "req_1",
            ...refusal,
          },
          {
            status: refusal.status,
            headers: { "content-type": "application/problem+json" },
          },
        )
      : HttpResponse.json({ status: "sent" });
  }),
  http.get("*/api/copilotkit/info", () =>
    HttpResponse.json({
      version: "1.92.0",
      agents: {},
      licenseStatus: runtimeLicence,
    }),
  ),
  http.all("*", () => HttpResponse.json({ status: 404 }, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  setCurrentOrganization("default");
  setSystemTime(new Date(NOW));
  role = "admin";
  licenceStatus = true;
  licence = endsIn(12.5);
  runtimeLicence = "unknown";
  personId = "priya";
  refusal = undefined;
  reads = 0;
  requests = [];
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  setSystemTime();
});
afterAll(async () => {
  await settleReactWork();
  server.close();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** Admin's pages the sidebar and the overview list, by where each goes. */
function AdminList() {
  return (
    <ul data-testid="admin">
      {useAdminSections().flatMap((section) =>
        section.items.map((item) => (
          <li key={item.title}>{(item.linkOptions as { to: string }).to}</li>
        )),
      )}
    </ul>
  );
}

function show(path = "/") {
  const root = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <>
            <LicenceBanner />
            <AdminList />
          </>
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/admin/license",
        component: LicensePage,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://openbot.invalid/api/copilotkit">
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { ...view, router };
}

const bar = { name: "OpenBot license" } as const;
type View = ReturnType<typeof show>;

async function settled(view: View) {
  await view.findByTestId("admin");
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Once a license has ended, the same sentence everywhere, with an address to press. */
const CONTACT = "sales@copilotkit.ai";
function saysWhoToWriteTo(shown: HTMLElement) {
  expect(shown.textContent).toContain(
    `Need more time, or want to buy? Email ${CONTACT} for a new key.`,
  );
  for (const link of within(shown).getAllByRole("link", { name: CONTACT }))
    expect(link.getAttribute("href")).toBe(`mailto:${CONTACT}`);
}

describe("who the bar tells, and from when", () => {
  test.each([
    ["a trial with 29 days left", endsIn(29.5), "29 days left"],
    ["a trial on its last day", endsIn(0.5), "Less than a day left"],
    [
      "a paid key issued for 30 days, with 10 left",
      endsIn(10.5, "paid", { warnFrom: at(-3.5) }),
      "10 days left",
    ],
    [
      "a paid license issued for a year, with 29 days left",
      endsIn(29.5, "paid", { warnFrom: at(-0.5) }),
      "29 days left",
    ],
    [
      "a paid license at the very moment to warn from",
      endsIn(14, "paid", { warnFrom: at(0) }),
      "14 days left",
    ],
    ["a paid license 1 day out", endsIn(1.5, "paid"), "1 day left"],
    ["a paid license on its last day", endsIn(0.5, "paid"), "Less than a day"],
    // The API's list of kinds is open: a newer server's reads as paid, so its end is still said.
    ["a kind this app doesn't know", endsIn(20.5, "site"), "20 days left"],
    // A server older than `warnFrom`: a trial at once, anything else from two weeks before.
    ["an older server's trial", unsaid(29.5), "29 days left"],
    ["an older server's paid license", unsaid(14, "paid"), "14 days left"],
    ["an older server's unknown kind", unsaid(13.5, "site"), "13 days left"],
  ])("%s", async (_what, answer, left) => {
    licence = answer;
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    const day = new Date(answer.expiresAt as string);
    // The exact day, with its year, and how long that is.
    // Its spaces don't break, so the day is never split from its month.
    const said = shown.textContent?.replace(/\s/g, " ");
    expect(said).toContain(` ${day.getDate()}, ${day.getFullYear()}`);
    expect(said).toContain(left);
    expect(
      within(shown).getByRole("button", { name: "Ask for more time" }),
    ).toBeTruthy();
    expect(
      within(shown)
        .getByRole("link", { name: "Put in a new key" })
        .getAttribute("href"),
    ).toBe("/admin/license");
  });

  test.each([
    ["a trial", endsIn(-3)],
    ["a paid license", endsIn(-3, "paid")],
    ["a kind this app doesn't know", endsIn(-3, "site")],
    ["an older server's paid license", unsaid(-3, "paid")],
  ])("%s that has ended says what a restart does", async (_what, answer) => {
    licence = answer;
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    expect(shown.textContent).toContain("ended on");
    expect(shown.textContent).toContain("next restart");
    expect(
      within(shown).getByRole("button", { name: "Ask for more time" }),
    ).toBeTruthy();
    saysWhoToWriteTo(shown);
  });

  test("before its end, nobody is told to write for a new key", async () => {
    licence = endsIn(0.5);
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    expect(within(shown).queryByRole("link", { name: CONTACT })).toBeNull();
  });

  test("a license that ends while the page is open is said to have ended, by the page's own clock", async () => {
    licence = endsIn(-1 / 24, "trial", { daysLeft: 0 });
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    expect(shown.textContent).toContain("ended on");
  });

  // A connected OpenBot takes a renewed license while it runs, so an app left open must hear of it.
  test("a license renewed while the page is open is said when the person comes back to it", async () => {
    licence = endsIn(2.5);
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    expect(shown.textContent).toContain("2 days left");

    licence = endsIn(20.5);
    setSystemTime(new Date(NOW + 10 * 60 * 1000));
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(shown.textContent).toContain("20 days left"));
    expect(reads).toBe(2);
  });

  test.each([
    // Issued for 30 days and renewed with 15 left: counted from 30 days before, it was never quiet.
    [
      "a paid key issued for 30 days, with 20 left",
      endsIn(20.5, "paid", { warnFrom: at(6.5) }),
    ],
    [
      "a paid license a minute before the moment to warn from",
      endsIn(14, "paid", { warnFrom: at(MINUTE) }),
    ],
    ["a paid license never to warn of", endsIn(5, "paid", { warnFrom: null })],
    ["a trial never to warn of", endsIn(5, "trial", { warnFrom: null })],
    [
      "an older server's paid license a minute more than two weeks out",
      unsaid(14 + MINUTE, "paid"),
    ],
    ["an evaluation, which OpenBot Desktop renews", endsIn(5, "evaluation")],
    ["an older server's evaluation", unsaid(5, "evaluation")],
    [
      "no license",
      endsIn(0, "none", {
        expiresAt: null,
        daysLeft: null,
        warnFrom: null,
        canRequestMoreTime: false,
      }),
    ],
  ])("%s says nothing", async (_what, answer) => {
    licence = answer;
    const view = show();
    await settled(view);
    expect(reads).toBe(1);
    expect(view.queryByRole("complementary", bar)).toBeNull();
  });

  test("where more time can't be asked for, the bar has no button for it", async () => {
    licence = endsIn(5, "trial", { canRequestMoreTime: false });
    const view = show();
    const shown = await view.findByRole("complementary", bar);
    expect(
      within(shown).queryByRole("button", { name: "Ask for more time" }),
    ).toBeNull();
  });
});

/*
 * FOUND 22 DEC 2026: on a license that had ended, CopilotKit's own provider told everybody, members
 * too, to renew at copilotkit.ai/pricing, in red over every screen. The server now says `unknown` to
 * the app of an OpenBot with its own license, and the provider draws nothing on that.
 */
describe("once a license has ended, only OpenBot's own bar speaks of it", () => {
  const notice = (view: View) => view.queryByText(/copilotkit\.ai\/pricing/);

  test.each([
    ["an admin", "admin", 1],
    ["a member", "member", 0],
  ] as const)("to %s", async (_who, as, bars) => {
    role = as;
    licence = endsIn(-3);
    const view = show();
    await settled(view);
    await waitFor(() =>
      expect(view.queryAllByRole("complementary", bar)).toHaveLength(bars),
    );
    expect(notice(view)).toBeNull();
  });

  // The provider does draw one here on the word it used to be told, so its absence above means something.
  test("told the license expired, the provider draws its own notice", async () => {
    runtimeLicence = "expired";
    role = "member";
    const view = show();
    await waitFor(() => expect(notice(view)).not.toBeNull());
  });
});

describe("where nobody is told, nothing is asked", () => {
  test.each([
    ["a member", { as: "member" }],
    // OpenBot Cloud, a project key, an evaluation: the server says so of each (`licenceStatus`).
    ["an OpenBot with no license of its own", { says: false }],
    ["a server older than the field", { says: undefined }],
    ["another organization", { in: "org_other" }],
  ] as [string, { as?: "member"; says?: boolean | undefined; in?: string }][])(
    "%s",
    async (_who, where) => {
      if (where.as) role = where.as;
      if ("says" in where) licenceStatus = where.says;
      if (where.in) setCurrentOrganization(where.in);
      const view = show();
      await settled(view);
      expect(view.queryByRole("complementary", bar)).toBeNull();
      // Admin doesn't list the page either.
      expect(view.getByTestId("admin").textContent).not.toContain(
        "/admin/license",
      );
      cleanup();
      const page = show("/admin/license");
      await page.findByText("Not available here");
      await page.findByText(
        "Only an OpenBot your company runs on a license of its own has one to show.",
      );
      expect(reads).toBe(0);
    },
  );
});

test("closed, it stays closed for the day, for this person only, and is back the next day", async () => {
  const view = show();
  const shown = await view.findByRole("complementary", bar);
  fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", bar)).toBeNull(),
  );
  const again = async () => {
    cleanup();
    queryClient.clear();
    const next = show();
    await settled(next);
    return next.queryByRole("complementary", bar);
  };
  expect(await again()).toBeNull();
  // Another admin on the same computer.
  personId = "sam";
  expect(await again()).not.toBeNull();
  personId = "priya";
  setSystemTime(new Date(NOW + DAY));
  expect(await again()).not.toBeNull();
});

test("Ask for more time sends the message, says it was sent, and the bar says so", async () => {
  const view = show();
  fireEvent.click(
    await view.findByRole("button", { name: "Ask for more time" }),
  );
  const dialog = within(await view.findByRole("dialog"));
  await userEvent
    .setup({ document })
    .type(
      dialog.getByRole("textbox", { name: "Message (optional)" }),
      "  We're still rolling out to the second office.  ",
    );
  fireEvent.click(dialog.getByRole("button", { name: "Send request" }));
  expect((await dialog.findByRole("status")).textContent).toContain(
    "priya.nair@northwind.example",
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]?.body).toEqual({
    message: "We're still rolling out to the second office.",
  });
  expect(requests[0]?.key).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  const shown = within(view.getByRole("complementary", bar));
  expect(shown.getByRole("status")).toBeTruthy();
  expect(shown.queryByRole("button", { name: "Ask for more time" })).toBeNull();
});

test("with no message, none is sent", async () => {
  const view = show("/admin/license");
  fireEvent.click(
    await view.findByRole("button", { name: "Ask for more time" }),
  );
  const dialog = within(await view.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Send request" }));
  await dialog.findByRole("status");
  expect(requests[0]?.body).toEqual({});
});

test.each([
  {
    status: 429,
    code: "RATE_LIMITED",
    detail:
      "You've already asked for more time several times. Try again later, or email sales@copilotkit.ai.",
  },
  {
    status: 503,
    code: "LICENCE_EXTENSION_NOT_SENT",
    detail:
      "Couldn't send your request for more time. Try again in a moment, or email sales@copilotkit.ai.",
  },
])(
  "refused with $code, the dialog says the server's sentence as it is and keeps the message",
  async (answer) => {
    refusal = answer;
    const view = show();
    fireEvent.click(
      await view.findByRole("button", { name: "Ask for more time" }),
    );
    const dialog = within(await view.findByRole("dialog"));
    const message = dialog.getByRole("textbox", { name: "Message (optional)" });
    await userEvent.setup({ document }).type(message, "Until March, please.");
    fireEvent.click(dialog.getByRole("button", { name: "Send request" }));
    expect((await dialog.findByRole("alert")).textContent).toBe(answer.detail);
    expect((message as HTMLTextAreaElement).value).toBe("Until March, please.");
    // Not sent, so the bar still offers it.
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(
      view.getByRole("button", { name: "Ask for more time" }),
    ).toBeTruthy();
  },
);

describe("Admin's License page", () => {
  test("is listed in Admin, and says the license, the day it ends and the steps for a new key", async () => {
    const list = show();
    await waitFor(() =>
      expect(list.getByTestId("admin").textContent).toContain("/admin/license"),
    );
    cleanup();
    queryClient.clear();
    // Far from the end, where the bar says nothing, the page is still here.
    licence = endsIn(200.5, "paid");
    const view = show("/admin/license");
    await view.findByRole("heading", { name: "License", level: 1 });
    expect(await view.findByText("Paid")).toBeTruthy();
    expect(view.container.textContent).toContain("200 days left");
    // Each command as the guide has it, with a copy button.
    expect(
      view.getByRole("button", { name: "Copy the key command" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Copy the upgrade command" }),
    ).toBeTruthy();
    expect(view.container.textContent).toContain(
      "npx --yes copilotkit@latest license --print",
    );
    // The same key from a browser, and the guide's own section, whose steps these are.
    expect(
      view
        .getByRole("link", { name: "the license key page" })
        .getAttribute("href"),
    ).toBe("https://dashboard.operations.copilotkit.ai/openbot/license");
    expect(
      view
        .getByRole("link", { name: "these steps in full" })
        .getAttribute("href"),
    ).toBe(
      "https://open.bot/resources/enterprise-agent-guide#when-the-trial-is-ending",
    );
    // FOUND 23 DEC 2026, on a real install: the upgrade alone left the backend on the old key, and
    // some memory missing. So one block upgrades and then restarts it, only if the upgrade went through.
    const upgrade = view.getByText(/^helm upgrade openbot oci:/).textContent;
    expect(upgrade).toMatch(
      /^helm upgrade openbot oci:\/\/ghcr\.io\/copilotkit\/charts\/openbot-bundle [\s\S]* &&\nkubectl --namespace openbot rollout restart deployment\/openbot-intelligence-app-api$/,
    );
  });

  /*
   * FOUND 22 DEC 2026: an admin who had paid for a year read "Ends on January 21, 29 days left", the end
   * of a key that is replaced by itself every month. These wordings are what is under test.
   */
  /** The row whose title is this, as read. */
  const row = (view: View, title: string) =>
    view
      .getByText(title, { exact: true })
      .closest<HTMLElement>("[data-slot=item]")?.textContent;
  const CALM = "There's nothing you need to do.";
  const LONGER = "Your plan may run longer than this key.";

  test("a paid license that renews by itself says so, that nothing is needed, and the date as the key's", async () => {
    licence = endsIn(29.5, "paid", { warnFrom: at(15.5), renewsItself: true });
    const view = show("/admin/license");
    await view.findByText("Paid");
    expect(row(view, "Renewal")).toContain(CALM);
    expect(row(view, "Renewal")).toContain("Automatic");
    expect(row(view, "This key ends on")).toContain("A new key arrives");
    expect(row(view, "This key ends on")).toMatch(/January.21,.2027/);
    expect(view.container.textContent).not.toContain("days left");
    expect(view.queryByText("Ends on", { exact: true })).toBeNull();
  });

  test.each([
    ["it is known not to", { renewsItself: false }],
    ["the server doesn't say, being older than the field", {}],
    // The server's last answer was good, and the days to warn in have come since.
    [
      "the days to warn in have come, whatever was answered",
      { renewsItself: true, warnFrom: at(-0.5) },
    ],
  ])(
    "a paid license speaks of its key, that the plan may run longer and how to get a new one, where %s",
    async (_why, over) => {
      licence = endsIn(13.5, "paid", { warnFrom: at(1), ...over });
      const view = show("/admin/license");
      await view.findByText("Paid");
      const key = row(view, "This key ends on");
      expect(key).toContain("13 days left");
      expect(key).toContain(LONGER);
      expect(key).toContain("Put in a new key");
      expect(view.queryByText("Renewal", { exact: true })).toBeNull();
      expect(view.container.textContent).not.toContain(CALM);
    },
  );

  test("a paid license whose key has ended never says it renews, whatever the last answer was", async () => {
    licence = endsIn(-1, "paid", { warnFrom: at(-15), renewsItself: true });
    const view = show("/admin/license");
    await view.findByText("Paid");
    expect(row(view, "This key ended on")).toContain("next restart");
    expect(view.queryByText("Renewal", { exact: true })).toBeNull();
    expect(view.container.textContent).not.toContain(CALM);
  });

  test("the bar on a paid license speaks of the key, and on a trial of the trial", async () => {
    licence = endsIn(5.5, "paid", { renewsItself: true });
    const paid = show();
    const shown = await paid.findByRole("complementary", bar);
    expect(shown.textContent).toContain("Your OpenBot license key ends on");
    cleanup();
    queryClient.clear();
    licence = endsIn(5.5, "trial");
    const trial = show();
    const told = await trial.findByRole("complementary", bar);
    expect(told.textContent).toContain("Your OpenBot trial ends on");
  });

  // Even from a server that said it renews: a trial's end is the end.
  test.each([
    ["trial", {}],
    ["trial", { renewsItself: true }],
    ["evaluation", { renewsItself: true }],
  ])(
    "%s keeps its page: the day it ends and the days left",
    async (kind, over) => {
      licence = endsIn(12.5, kind, { warnFrom: at(3), ...over });
      const view = show("/admin/license");
      await view.findByText(kind === "trial" ? "Trial" : "Evaluation");
      expect(row(view, "Ends on")?.replace(/\s/g, " ")).toBe(
        "Ends on12 days leftJanuary 4, 2027",
      );
      expect(view.container.textContent).toContain(
        "See when this OpenBot's license ends, ask for more time, and put in a new key.",
      );
      expect(view.queryByText("Renewal", { exact: true })).toBeNull();
      expect(view.container.textContent).not.toContain("This key");
    },
  );

  test("once it has ended, says who to write to, by its end and by the step that gets the key", async () => {
    licence = endsIn(-3);
    const view = show("/admin/license");
    await view.findByText("Ended on");
    const page = view.container.querySelector("main") ?? view.container;
    saysWhoToWriteTo(page as HTMLElement);
    expect(
      within(page as HTMLElement).getAllByRole("link", { name: CONTACT }),
    ).toHaveLength(2);
    // More time can still be asked for, and a key that was renewed since is still got the same way.
    expect(
      within(page as HTMLElement).getByRole("button", {
        name: "Ask for more time",
      }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Copy the key command" }),
    ).toBeTruthy();
  });

  test("an evaluation that has ended names nobody to write to", async () => {
    licence = endsIn(-3, "evaluation");
    const view = show("/admin/license");
    await view.findByText("Ended on");
    expect(view.queryByRole("link", { name: CONTACT })).toBeNull();
  });

  test("an evaluation has no request and no key to put in: OpenBot Desktop renews it", async () => {
    licence = endsIn(5, "evaluation");
    const view = show("/admin/license");
    expect(await view.findByText("Evaluation")).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Ask for more time" }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: "Copy the key command" }),
    ).toBeNull();
  });
});
