/**
 * Report a bug, and the reports a person has sent.
 *
 * Asked for on a dogfood of my.open.bot: "a very simple report bug flow that has a couple of text
 * fields and optional screenshot and/or file upload, and then let the server pull in that log info
 * behind the scenes". The person writes what went wrong and what they expected, and may add a
 * screenshot or a file. The app adds its version and its recent failed requests itself; a file the
 * server would refuse is refused before anything is sent. After Send the screen says the report is
 * saved, with its number. Your bug reports lists the person's own reports, and Admin lists everyone's.
 *
 * The screens, the client and the router are the app's own; the server is a stand-in `fetch` at the
 * API's addresses.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { ReportDetailPage } from "@/components/bug-reports/report-detail-page";
import { ReportListPage } from "@/components/bug-reports/report-list-page";
import type { BugReport, BugReportPage } from "@/lib/api/generated/model";
import { client } from "@/lib/client";
import { forgetRecentFailures } from "@/lib/bug-reports/recent-failures";
import { setProblemClock } from "@/lib/desktop/problems";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { settleReactWork } from "./settle-react-work";

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const REPORTS = `/api/v2/organizations/${ORGANIZATION}/bug-reports`;
const REQUEST_ID = "req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10";

const originalFetch = globalThis.fetch;

type Sent = { form: FormData; idempotencyKey: string | null };
let sent: Sent[] = [];
let listed: URL[] = [];
/** How the next sends are answered, before the server takes one. */
let postAnswers: Response[] = [];

/** A report as the API answers it (BugReport in api/openapi/bug-reports.yaml). */
const REPORT: BugReport = {
  id: "bug_1",
  number: 12,
  status: "looked-at",
  createdAt: "2026-12-02T10:30:00.000Z",
  updatedAt: "2026-12-02T12:00:00.000Z",
  whatHappened:
    "My Bot stopped halfway through the email.\nIt said nothing after that.",
  expected: "The whole email.",
  pageUrl: "/channel/abc",
  attachments: [
    {
      id: "file_1",
      name: "screen.png",
      contentType: "image/png",
      bytes: 204800,
      url: `${REPORTS}/bug_1/attachments/file_1`,
    },
  ],
  reporter: { id: "person_1", name: "Maya Chen", email: "maya@example.com" },
};

beforeAll(() => GlobalRegistrator.register({ url: "https://my.open.bot/" }));
beforeEach(() => {
  sent = [];
  listed = [];
  postAnswers = [];
  setProblemClock();
  forgetRecentFailures();
  setCurrentOrganization(ORGANIZATION);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.href);
      if (url.pathname === REPORTS && init?.method === "POST") {
        sent.push({
          form: init.body as FormData,
          idempotencyKey: new Headers(init.headers).get("idempotency-key"),
        });
        const answer = postAnswers.shift();
        if (answer) return answer;
        return Response.json(
          {
            ...REPORT,
            id: "bug_2",
            number: 13,
            status: "received",
            attachments: [],
          } satisfies BugReport,
          { status: 201 },
        );
      }
      if (url.pathname === REPORTS) {
        listed.push(url);
        return Response.json({
          bugReports: [REPORT],
          nextCursor: null,
        } satisfies BugReportPage);
      }
      if (url.pathname === `${REPORTS}/bug_1`) return Response.json(REPORT);
      // Anything else fails, as a server would answer a request it can't serve.
      return Response.json(
        {
          type: "https://open.bot/errors/internal",
          title: "Internal error",
          status: 500,
          detail: "Something broke.",
          code: "INTERNAL",
        },
        {
          status: 500,
          headers: {
            "content-type": "application/problem+json",
            "x-request-id": REQUEST_ID,
          },
        },
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(undefined);
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(at: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute();
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ path, getParentRoute: () => root, component });
  const router = createRouter({
    routeTree: root.addChildren([
      route("/report-a-bug", () => <ReportBugPage from="/channel/abc" />),
      route("/bug-reports", () => <ReportListPage scope="mine" />),
      route("/bug-reports/$reportId", () => (
        <ReportDetailPage reportId="bug_1" scope="mine" />
      )),
      route("/admin/bug-reports", () => (
        <ReportListPage scope="organization" />
      )),
      route("/admin/bug-reports/$reportId", () => (
        <ReportDetailPage reportId="bug_1" scope="organization" />
      )),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

function file(name: string, type: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

/** A request the app made earlier that failed, as the person met it before reporting. */
async function somethingFailed() {
  await client(
    `/api/v2/organizations/${ORGANIZATION}/conversations?token=tok_abc123`,
    { method: "POST", body: { text: "a private message" } },
  ).catch(() => undefined);
  // The request id and the code are read from a copy of the answer.
  await settleReactWork();
}

test("a report with no file sends what the person wrote, where they were, and the app's own details, then says it is saved", async () => {
  await somethingFailed();
  const { view, user } = draw("/report-a-bug");

  expect(
    await view.findByRole("heading", { name: "Report a bug" }),
  ).toBeTruthy();
  expect(
    view.getByText(
      "OpenBot adds the technical details itself, such as its version and recent errors. None of your messages are sent.",
    ),
  ).toBeTruthy();

  // Nothing written: nothing is sent, and the field says what is missing.
  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(await view.findByText("Say what went wrong.")).toBeTruthy();
  expect(sent).toHaveLength(0);

  await user.type(
    view.getByLabelText("What went wrong"),
    "My Bot stopped halfway through the email.",
  );
  await user.type(
    view.getByLabelText("What did you expect"),
    "The whole email.",
  );
  await user.click(view.getByRole("button", { name: "Send report" }));

  await waitFor(() => expect(sent).toHaveLength(1));
  const [report] = sent;
  expect(report?.form.get("whatHappened")).toBe(
    "My Bot stopped halfway through the email.",
  );
  expect(report?.form.get("expected")).toBe("The whole email.");
  expect(report?.form.get("pageUrl")).toBe("/channel/abc");
  expect(report?.form.getAll("attachments")).toEqual([]);
  expect(report?.idempotencyKey).toBeTruthy();
  const details = JSON.parse(String(report?.form.get("client")));
  expect(details).toMatchObject({
    platform: "web",
    userAgent: navigator.userAgent,
  });
  expect(typeof details.appVersion).toBe("string");
  // The failed request is there by its request id; its query and its body are not.
  expect(details.recentFailures).toEqual([
    {
      at: expect.any(String),
      method: "POST",
      path: `/api/v2/organizations/${ORGANIZATION}/conversations`,
      status: 500,
      requestId: REQUEST_ID,
      code: "INTERNAL",
    },
  ]);
  const said = String(report?.form.get("client"));
  for (const secret of ["tok_abc123", "a private message", "?"])
    expect([secret, said.includes(secret)]).toEqual([secret, false]);

  // The sent state: the report's number, saved for the OpenBot team. No reply is promised.
  expect(await view.findByText("Report #13 is saved")).toBeTruthy();
  expect(
    view.getByText(
      "The OpenBot team will look at it. You can see where it stands in Your bug reports.",
    ),
  ).toBeTruthy();
  expect(view.queryByLabelText("What went wrong")).toBeNull();
  expect(view.getByRole("link", { name: /Your bug reports/ })).toBeTruthy();
  expect(
    view.getByRole("button", { name: "See the report" }).getAttribute("href"),
  ).toBe("/bug-reports/bug_2");
});

test("a screenshot is sent with the report, and can be taken off before sending", async () => {
  const { view, user } = draw("/report-a-bug");
  const picker = (await view.findByLabelText(
    "Add a screenshot or file",
  )) as HTMLInputElement;

  await user.upload(picker, [
    file("screen.png", "image/png", 2048),
    file("app.log", "", 1024),
  ]);
  expect(await view.findByText("screen.png")).toBeTruthy();
  expect(view.getByText("app.log")).toBeTruthy();
  await user.click(view.getByRole("button", { name: "Remove app.log" }));
  expect(view.queryByText("app.log")).toBeNull();

  await user.type(
    view.getByLabelText("What went wrong"),
    "The page went blank.",
  );
  await user.click(view.getByRole("button", { name: "Send report" }));

  await waitFor(() => expect(sent).toHaveLength(1));
  const attached = sent[0]?.form.getAll("attachments") as File[];
  expect(attached.map((one) => [one.name, one.size])).toEqual([
    ["screen.png", 2048],
  ]);
  expect(sent[0]?.form.get("expected")).toBeNull();
  expect(await view.findByText("Report #13 is saved")).toBeTruthy();
});

test("a file over 10 MB, a kind the server won't take, and a fourth file are refused before anything is sent", async () => {
  const { view, user } = draw("/report-a-bug");
  const picker = (await view.findByLabelText(
    "Add a screenshot or file",
  )) as HTMLInputElement;
  // The picker offers only what can be added; a dropped-in file is still checked.
  expect(picker.accept).toContain("image/png");
  expect(picker.accept).toContain(".log");

  await user.upload(
    picker,
    file("huge.png", "image/png", 10 * 1024 * 1024 + 1),
  );
  expect(await view.findByText("huge.png is over 10 MB.")).toBeTruthy();

  // `upload` honours `accept`, as a browser's picker does; a file dropped or forced past it is
  // still checked by the screen.
  Object.defineProperty(picker, "files", {
    configurable: true,
    value: [file("setup.exe", "application/x-msdownload", 100)],
  });
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  expect(
    await view.findByText(
      "setup.exe can't be added. Add an image, a PDF or a text file.",
    ),
  ).toBeTruthy();

  await user.upload(picker, [
    file("one.png", "image/png", 10),
    file("two.png", "image/png", 10),
    file("three.png", "image/png", 10),
    file("four.png", "image/png", 10),
  ]);
  expect(await view.findByText("You can add up to 3 files.")).toBeTruthy();
  expect(view.queryByText("four.png")).toBeNull();
  expect(view.getByText("three.png")).toBeTruthy();
  expect(view.queryByText("huge.png")).toBeNull();
  expect(view.queryByText("setup.exe")).toBeNull();
  expect(sent).toHaveLength(0);
});

test("Your bug reports lists the person's own, each with its number, date, first line and status, and opens one", async () => {
  const { view, user } = draw("/bug-reports");

  const row = await view.findByRole("link", {
    name: /My Bot stopped halfway through the email\./,
  });
  expect(within(row).getByText("Report #12 · Dec 2, 2026")).toBeTruthy();
  expect(within(row).getByText("Looked at")).toBeTruthy();
  // Only the first line: the rest is on the report.
  expect(row.textContent).not.toContain("It said nothing after that.");
  // The person's own: no scope asked for, and nobody else's name.
  expect(listed.map((url) => url.searchParams.get("scope"))).toEqual([null]);
  expect(row.textContent).not.toContain("Maya Chen");

  await user.click(row);
  expect(await view.findByRole("heading", { name: "Report #12" })).toBeTruthy();
  expect(view.getByText("Reported Dec 2, 2026.")).toBeTruthy();
  expect(view.getByText("Looked at")).toBeTruthy();
  expect(view.getByText("/channel/abc")).toBeTruthy();
  expect(view.getByText("The whole email.")).toBeTruthy();
  expect(view.getByText("screen.png")).toBeTruthy();
  expect(view.getByText("200 KB")).toBeTruthy();
  expect(view.queryByText("Reported by")).toBeNull();
});

test("an admin's Bug reports lists everyone's in the organization, with who reported each", async () => {
  const { view, user } = draw("/admin/bug-reports");

  expect(
    await view.findByRole("heading", { name: "Bug reports" }),
  ).toBeTruthy();
  const row = await view.findByRole("link", {
    name: /My Bot stopped halfway through the email\./,
  });
  expect(
    within(row).getByText("Report #12 · Maya Chen · Dec 2, 2026"),
  ).toBeTruthy();
  expect(listed.map((url) => url.searchParams.get("scope"))).toEqual([
    "organization",
  ]);
  // Nobody reports a bug from Admin's list; it is for reading them.
  expect(view.queryByRole("link", { name: "Report a bug" })).toBeNull();

  await user.click(row);
  expect(await view.findByRole("heading", { name: "Report #12" })).toBeTruthy();
  expect(view.getByText("Reported by")).toBeTruthy();
  expect(view.getByText("Maya Chen")).toBeTruthy();
  // Back to Admin's list, not to the person's own.
  expect(
    view.getByRole("button", { name: "Bug reports" }).getAttribute("href"),
  ).toBe("/admin/bug-reports");
});

test("Send again after a send that failed is the same report, and the server's refusal is said in its words", async () => {
  /*
   * A send that got no answer at all waits for OpenBot to answer again before it goes, as every write
   * does (lib/desktop/connection-lost.ts); one the server failed on is pressed again by the person.
   */
  postAnswers = [
    Response.json(
      {
        type: "https://open.bot/errors/internal",
        title: "Internal error",
        status: 500,
        detail: "OpenBot couldn't save the report. Try again.",
      },
      {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      },
    ),
    Response.json(
      {
        type: "https://open.bot/errors/payload-too-large",
        title: "Payload too large",
        status: 413,
        detail: "screen.png is over 10 MB.",
        code: "PAYLOAD_TOO_LARGE",
      },
      {
        status: 413,
        headers: { "content-type": "application/problem+json" },
      },
    ),
  ];
  const { view, user } = draw("/report-a-bug");
  await user.type(
    await view.findByLabelText("What went wrong"),
    "The page went blank.",
  );

  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(
    await view.findByText("OpenBot couldn't save the report. Try again."),
  ).toBeTruthy();
  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(await view.findByText("screen.png is over 10 MB.")).toBeTruthy();
  // Nothing changed between the two, so the server is asked to make it once.
  expect(sent).toHaveLength(2);
  expect(sent[1]?.idempotencyKey).toBe(sent[0]?.idempotencyKey);

  // A change makes it another report, with a key of its own.
  await user.type(view.getByLabelText("What went wrong"), " Again.");
  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(await view.findByText("Report #13 is saved")).toBeTruthy();
  expect(sent[2]?.idempotencyKey).not.toBe(sent[0]?.idempotencyKey);
});

test("a status this app doesn't know yet reads as received", async () => {
  const { view } = draw("/bug-reports");
  const row = await view.findByRole("link", { name: /My Bot stopped/ });
  expect(within(row).getByText("Looked at")).toBeTruthy();
  cleanup();
  const later = { ...REPORT, status: "waiting-on-vendor" };
  const answer = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input), location.href).pathname === REPORTS
        ? Response.json({ bugReports: [later], nextCursor: null })
        : answer(input, init),
    { preconnect: originalFetch.preconnect },
  );
  const again = draw("/bug-reports").view;
  const one = await again.findByRole("link", { name: /My Bot stopped/ });
  expect(within(one).getByText("Received")).toBeTruthy();
});
