/**
 * Report a bug, sent to CopilotKit.
 *
 * Asked for on a dogfood of my.open.bot: "a very simple report bug flow that has a couple of text
 * fields and optional screenshot and/or file upload, and then let the server pull in that log info
 * behind the scenes". The person writes what went wrong and what they expected, and may add a
 * screenshot or a file. The app adds its version and its recent failed requests itself; a file the
 * server would refuse is refused before anything is sent.
 *
 * Then, from David: a report goes to CopilotKit and nowhere else, never to the person's own
 * organization, and OpenBot keeps no copy. So after Send the screen says the report went to
 * CopilotKit, with CopilotKit's issue for it, and there is no Your bug reports or Admin's Bug
 * reports to read them in. Whoever runs an OpenBot can switch bug reporting off
 * (getDeployment's bugReports); then nothing offers Report a bug.
 *
 * The screens, the client and the router are the app's own; the server is a stand-in `fetch` at the
 * API's addresses, answering as api/openapi/bug-reports.yaml says.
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
  useSearch,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ADMIN_SECTIONS } from "@/components/admin/admin-sections";
import { ReportBugMenuItem } from "@/components/app-sidebar/report-bug-item";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { ChatReportAction } from "@/components/channels/chat-report-action";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/toast";
import type { BugReport } from "@/lib/api/generated/model";
import { forgetRecentFailures } from "@/lib/bug-reports/recent-failures";
import { client } from "@/lib/client";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { setProblemClock } from "@/lib/desktop/problems";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// A report carries the failed requests of whoever files it (lib/bug-reports/recent-failures.ts).
signedInForEachTest();

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const REPORTS = `/api/v2/organizations/${ORGANIZATION}/bug-reports`;
const REQUEST_ID = "req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10";

const originalFetch = globalThis.fetch;

type Sent = { form: FormData; idempotencyKey: string | null };
let sent: Sent[] = [];
/** How the next sends are answered, before the server takes one. */
let postAnswers: Response[] = [];

/** A report as the API answers createBugReport (BugReport in api/openapi/bug-reports.yaml). */
const SENT: BugReport = {
  id: "0b6f3c1e-7d2a-4f5b-9c8e-1a2b3c4d5e6f",
  number: 13,
  status: "received",
  createdAt: "2026-12-08T10:30:00.000Z",
  updatedAt: "2026-12-08T10:30:00.000Z",
  whatHappened: "My Bot stopped halfway through the email.",
  expected: "The whole email.",
  pageUrl: "/channel/abc",
  attachments: [],
  reporter: { id: "person_1", name: "Maya Chen", email: "maya@example.com" },
  sentTo: "copilotkit",
  issue: "FOR-123",
};

beforeAll(() => GlobalRegistrator.register({ url: "https://my.open.bot/" }));
beforeEach(() => {
  sent = [];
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
        return Response.json(SENT, { status: 201 });
      }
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

/** What the server says this OpenBot offers; `bugReports: false` is reporting switched off. */
const CAPABILITIES: DeploymentCapabilities = {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  bugReports: true,
};

function draw(at: string, capabilities: DeploymentCapabilities = CAPABILITIES) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), capabilities);
  const root = createRootRoute();
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ path, getParentRoute: () => root, component });
  const router = createRouter({
    routeTree: root.addChildren([
      // Read as the app's route reads it: where Report a bug was chosen, and the reply it was under.
      route("/report-a-bug", () => {
        const { from, at } = useSearch({ strict: false }) as {
          from?: string;
          at?: string;
        };
        return <ReportBugPage at={at} from={from} />;
      }),
      // Every other place that offers Report a bug: Help, a stopped answer, a response's menu.
      route("/channel/abc", () => (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Help</DropdownMenuTrigger>
            <DropdownMenuContent>
              <ReportBugMenuItem />
            </DropdownMenuContent>
          </DropdownMenu>
          <ChatReportAction
            kind="stopped"
            reason="The Bot stopped before it finished."
            threadId="thread_1"
          />
          <ChatReportAction
            kind="response"
            messageId="reply_1"
            threadId="thread_1"
          />
        </>
      )),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  // The app's own record of where the person has been, as `router.tsx` starts it.
  unfollow = followHistory(router as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Toaster>
        <RouterProvider router={router as never} />
      </Toaster>
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

let unfollow = () => {};
afterEach(() => {
  unfollow();
  unfollow = () => {};
  sessionStorage.clear();
});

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

test("a report with no file sends what the person wrote, where they were, and the app's own details, then says it went to CopilotKit", async () => {
  await somethingFailed();
  const { view, user, router } = draw("/channel/abc");
  await user.click(await view.findByRole("button", { name: "Help" }));
  await user.click(await view.findByRole("menuitem", { name: "Report a bug" }));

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

  /*
   * Sent, the person is back where they chose Report a bug, and a toast says where it went, with
   * CopilotKit's issue for it. No reply is promised.
   */
  expect(await view.findByText("Sent to OpenBot by CopilotKit")).toBeTruthy();
  expect(
    view.getByText(
      "The OpenBot team will look into it. Its reference is FOR-123.",
    ),
  ).toBeTruthy();
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/abc"),
  );
  expect(view.queryByLabelText("What went wrong")).toBeNull();
  // OpenBot keeps no copy, so nothing offers a list of reports or one to open.
  expect(view.queryByText(/Your bug reports/)).toBeNull();
  expect(view.queryByRole("button", { name: "See the report" })).toBeNull();
});

/*
 * FOUND IN DOGFOODING (11 Dec 2026): a person looking for their version to put in a report. Inside
 * OpenBot Desktop the window shows the desktop app's own version beside their name, but a report
 * from it named only the release of the OpenBot the window showed. A report now names the version
 * the person sees: here OpenBot Desktop 1.2.8 connected to an OpenBot on 1.2.10, which the server
 * adds to the report itself.
 */
test("a report from OpenBot Desktop names the desktop app's own version, the one beside the person's name", async () => {
  const release = document.createElement("meta");
  release.name = "openbot:release";
  release.content = "1.2.10";
  document.head.append(release);
  const shell = window as unknown as Record<string, unknown>;
  // The desktop app around the page, answering as desktop/src-tauri/src/desktop_page.rs does.
  shell.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (command: string) => {
      if (command.endsWith("|update_offer"))
        return {
          version: null,
          current: "1.2.8",
          installing: null,
          updatesItself: true,
          ready: null,
        };
      throw `Command ${command} not found`;
    },
  };
  try {
    const { view, user } = draw("/report-a-bug");
    await user.type(
      await view.findByLabelText("What went wrong"),
      "The update banner offered an older version.",
    );
    await user.click(view.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(JSON.parse(String(sent[0]?.form.get("client")))).toMatchObject({
      appVersion: "1.2.8",
      platform: "desktop",
    });
  } finally {
    delete shell.__TAURI_INTERNALS__;
    release.remove();
  }
});

/*
 * FOUND ON A DOGFOOD OF 1.2.14: "After clicking on the 'report a bug' tool tip below the chat, I have
 * no way of closing it." The screen a reply's Report a problem opened had only Send report: the person
 * had to pick something in the sidebar to leave it, and lost their place in the conversation. Every
 * assistant opens its report over the chat, with a close and a Cancel, and leaves the person at the
 * reply. Here it is a screen (the layout skill, "Screens, Not Dialogs"), so Back, Cancel and Send each
 * go back to the conversation, at the reply.
 */
test("a reply's report goes back to the reply: by Cancel, by Back, and once sent", async () => {
  const { view, user, router } = draw("/channel/abc");
  const openFromReply = async () => {
    await user.click(
      await view.findByRole("button", { name: "Response options" }),
    );
    await user.click(
      await view.findByRole("menuitem", {
        name: "Report a problem with this response",
      }),
    );
    await view.findByRole("heading", { name: "Report a bug" });
  };
  const backAtTheReply = () =>
    waitFor(() => {
      expect(router.state.location.pathname).toBe("/channel/abc");
      expect(router.state.location.hash).toBe("message-reply_1");
      expect(view.queryByRole("heading", { name: "Report a bug" })).toBeNull();
    });

  await openFromReply();
  await user.click(view.getByRole("button", { name: "Cancel" }));
  await backAtTheReply();
  expect(sent).toHaveLength(0);

  // The bar above the title goes back too, named for where it goes.
  await openFromReply();
  await user.click(view.getByRole("button", { name: "Conversation" }));
  await backAtTheReply();
  expect(sent).toHaveLength(0);

  // Gone back through the history, not forward to a new copy of the conversation: Back leaves it.
  expect(router.history.canGoBack()).toBe(false);

  await openFromReply();
  await user.click(view.getByRole("button", { name: "Send report" }));
  await backAtTheReply();
  expect(sent).toHaveLength(1);
  expect(await view.findByText("Sent to OpenBot by CopilotKit")).toBeTruthy();
});

test("the app has no screen that lists bug reports, in the app or in Admin", () => {
  const router = createRouter({ routeTree, context: {} as never });
  const paths = Object.keys(router.routesByPath);
  expect(paths).toContain("/report-a-bug");
  expect(paths.filter((path) => path.includes("bug-reports"))).toEqual([]);
  const admin = ADMIN_SECTIONS.flatMap((section) =>
    section.items.map((item) => item.title),
  );
  expect(admin).not.toContain("Bug reports");
});

test("with bug reporting switched off, nothing offers Report a bug, and its page says it's off", async () => {
  const on = draw("/channel/abc");
  await on.user.click(await on.view.findByRole("button", { name: "Help" }));
  expect(await on.view.findByRole("menuitem", { name: "Report a bug" }));
  expect(on.view.getByRole("button", { name: "Report a bug" })).toBeTruthy();
  expect(
    on.view.getByRole("button", { name: "Response options" }),
  ).toBeTruthy();
  cleanup();

  const off = draw("/channel/abc", { ...CAPABILITIES, bugReports: false });
  await off.user.click(await off.view.findByRole("button", { name: "Help" }));
  await settleReactWork();
  expect(off.view.queryByRole("menuitem", { name: "Report a bug" })).toBeNull();
  expect(off.view.queryByRole("button", { name: "Report a bug" })).toBeNull();
  // The response's options menu held only Report a problem, so it goes too.
  expect(
    off.view.queryByRole("button", { name: "Response options" }),
  ).toBeNull();
  cleanup();

  // Opened by its address all the same: the page says so, and there is no form to send.
  const page = draw("/report-a-bug", { ...CAPABILITIES, bugReports: false });
  expect(
    await page.view.findByText("Bug reporting is turned off for this OpenBot."),
  ).toBeTruthy();
  expect(page.view.queryByRole("button", { name: "Send report" })).toBeNull();
  expect(sent).toHaveLength(0);
});

test("with bug reporting switched off, its page doesn't invite a report it then says is off", async () => {
  // Seen on the fused end-to-end run: "Tell OpenBot by CopilotKit what went wrong" over "Bug
  // reporting is turned off". Where it's off, the page says only that.
  const page = draw("/report-a-bug", { ...CAPABILITIES, bugReports: false });
  expect(
    await page.view.findByRole("heading", { name: "Report a bug" }),
  ).toBeTruthy();
  expect(
    page.view.getByText("Bug reporting is turned off for this OpenBot."),
  ).toBeTruthy();
  expect(page.view.queryByText(/Tell OpenBot by CopilotKit/)).toBeNull();
  cleanup();

  // Where it's on, the invitation stays.
  const on = draw("/report-a-bug");
  expect(
    await on.view.findByText(
      "Tell OpenBot by CopilotKit what went wrong, and they'll look into it.",
    ),
  ).toBeTruthy();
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
  // Opened by its address, with nowhere to go back to: the form's card says it went, in place.
  expect(
    await view.findByRole("heading", { name: "Sent to OpenBot by CopilotKit" }),
  ).toBeTruthy();
  expect(
    view.getByText(
      "The OpenBot team will look into it. Its reference is FOR-123.",
    ),
  ).toBeTruthy();
  expect(view.queryByLabelText("What went wrong")).toBeNull();
  expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(view.getByRole("button", { name: "Report another bug" })).toBeTruthy();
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

test("a report that couldn't be sent says so, and Send again is the same report; a refusal is said in its words", async () => {
  /*
   * A send that got no answer at all waits for OpenBot to answer again before it goes, as every write
   * does (lib/desktop/connection-lost.ts). One OpenBot couldn't pass on to CopilotKit (503
   * BUG_REPORTS_UNAVAILABLE: nothing is kept) is pressed again by the person.
   */
  postAnswers = [
    Response.json(
      {
        type: "https://open.bot/errors/bug-reports-unavailable",
        title: "Bug reports aren't available right now.",
        status: 503,
        detail:
          "Couldn't send your bug report just now. Try again in a moment.",
        code: "BUG_REPORTS_UNAVAILABLE",
        category: "dependency",
        retryable: true,
      },
      {
        status: 503,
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
    await view.findByText(
      "Couldn't send your bug report just now. Try again in a moment.",
    ),
  ).toBeTruthy();
  expect(view.queryByText("Sent to OpenBot by CopilotKit")).toBeNull();
  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(await view.findByText("screen.png is over 10 MB.")).toBeTruthy();
  // Nothing changed between the two, so the server is asked to make it once.
  expect(sent).toHaveLength(2);
  expect(sent[1]?.idempotencyKey).toBe(sent[0]?.idempotencyKey);

  // A change makes it another report, with a key of its own.
  await user.type(view.getByLabelText("What went wrong"), " Again.");
  await user.click(view.getByRole("button", { name: "Send report" }));
  expect(await view.findByText("Sent to OpenBot by CopilotKit")).toBeTruthy();
  expect(sent[2]?.idempotencyKey).not.toBe(sent[0]?.idempotencyKey);
});
