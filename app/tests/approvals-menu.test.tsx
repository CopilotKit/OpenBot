import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ConversationApprovals,
  SkipApprovalsLine,
} from "@/components/approvals/skip-approvals";
import { PHONE_QUERY } from "@/components/message-box/message-box";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * THE APPROVALS MENU IN THE NEW DESIGN'S MESSAGE BOX: "Approvals in this conversation".
 *
 * The design lists what this conversation can be: the person's own approval mode, and Skip approvals,
 * then Change your approval mode. Seen on a test server: an organization with Skip approvals off (a
 * team's start, until an admin turns it on) got the mode alone, under a heading that promised a
 * choice. So Skip approvals keeps its row in every state: chosen, it turns on for this conversation
 * only, the line over the box says so with Turn off, and the mode's row turns it off again. Where the
 * server says it can't be on, the row is there, unavailable, saying why, and choosing it asks nothing
 * of the server.
 *
 * The conversation's Bot plays no part: the choice is the conversation's, kept by the server and read
 * by every run in it, a connected Bot's over plain AG-UI as a built-in one's.
 *
 * Through the real components and the real requests, answered by a fake that checks each answer
 * against the API's own schema (approvals-api.ts). A laptop's window, then a phone's.
 */
setDefaultTimeout(15_000);

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
  document.documentElement.removeAttribute("data-redesign");
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const BOT = "connected-bot";
const THREAD = "thread-with-a-connected-bot";
let skip = new SkipApprovalsServer(() => BOT);

function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    const mode = skip.answer(
      method,
      url,
      typeof init?.body === "string" ? init.body : null,
    );
    if (mode) return mode;
    const inbox = approvalInboxResponse(url, {
      enabled: true,
      preferences: { enabled: true, mode: "manual" },
      team: { defaultMode: "manual", ...skip.team() },
    });
    if (inbox) return inbox;
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

/** The box's shield and the line over the box, as a conversation draws them. */
function draw() {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  document.documentElement.setAttribute("data-redesign", "");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SkipApprovalsLine threadId={THREAD} />
          <ConversationApprovals threadId={THREAD} />
        </ShellProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const SHIELD = /^Approvals: /;
const SKIP = /^Skip approvals/;
const MODE = /^Manual/;

async function openMenu(view: ReturnType<typeof draw>) {
  fireEvent.click(await view.findByRole("button", { name: SHIELD }));
  return view.findByRole("menu", { name: "Approvals in this conversation" });
}

function fresh(available: boolean | undefined) {
  skip = new SkipApprovalsServer(() => BOT);
  skip.available = available;
  serve();
}

test("Skip approvals turns on for this conversation alone, says so over the box, and the mode's row turns it off", async () => {
  fresh(true);
  const view = draw();
  let menu = await openMenu(view);
  expect(
    within(menu)
      .getByRole("menuitemradio", { name: MODE })
      .getAttribute("aria-checked"),
  ).toBe("true");
  const choice = within(menu).getByRole("menuitemradio", { name: SKIP });
  expect(choice.getAttribute("aria-disabled")).not.toBe("true");
  fireEvent.click(choice);
  await waitFor(() =>
    expect(skip.written.map(({ skipApprovals }) => skipApprovals)).toEqual([
      true,
    ]),
  );
  // This conversation's own choice, never the Bot's or the person's mode.
  expect(skip.written[0]?.path.endsWith(`/approval-modes/${THREAD}`)).toBe(
    true,
  );
  // On: the line over the box, with its way off, and the shield says it.
  await view.findByRole("button", { name: "Turn off Skip approvals" });
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: SHIELD }).getAttribute("data-skips"),
    ).toBe(""),
  );
  menu = await openMenu(view);
  expect(
    within(menu)
      .getByRole("menuitemradio", { name: SKIP })
      .getAttribute("aria-checked"),
  ).toBe("true");
  // The person's own mode is the way back.
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: MODE }));
  await waitFor(() =>
    expect(skip.written.map(({ skipApprovals }) => skipApprovals)).toEqual([
      true,
      false,
    ]),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", { name: "Turn off Skip approvals" }),
    ).toBeNull(),
  );
});

for (const available of [false, undefined])
  test(`${available === false ? "where the organization has it off" : "on a server without it"}, Skip approvals keeps its row, unavailable, with why, and asks nothing of the server`, async () => {
    fresh(available);
    const view = draw();
    const menu = await openMenu(view);
    const choice = await within(menu).findByRole("menuitemradio", {
      name: SKIP,
    });
    await waitFor(() =>
      expect(choice.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(
      choice.querySelector("[data-slot=skip-approvals-unavailable]"),
    ).not.toBeNull();
    expect(
      within(menu)
        .getByRole("menuitemradio", { name: MODE })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(menu).getByRole("menuitem", { name: "Change your approval mode" }),
    ).toBeDefined();
    fireEvent.click(choice);
    await settleReactWork();
    expect(skip.written).toEqual([]);
    expect(
      view.queryByRole("button", { name: "Turn off Skip approvals" }),
    ).toBeNull();
  });

test("the menu's Close closes it", async () => {
  fresh(true);
  const view = draw();
  const menu = await openMenu(view);
  fireEvent.click(within(menu).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(
      view.queryByRole("menu", { name: "Approvals in this conversation" }),
    ).toBeNull(),
  );
});

type Viewport = { width: number; height: number };
const viewport = (size: Viewport) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: Viewport) => void };
    }
  ).happyDOM.setViewport(size);

test("on a phone it is the design's sheet, with the same choices and the same effect", async () => {
  /*
   * happy-dom answers a media query list ("a, b") as never matching, where a browser matches it when
   * any of its queries does; the phone's is such a list, so each of its queries is asked on its own.
   */
  const own = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = own.call(window, query);
    const each = query.split(",").map((one) => own.call(window, one.trim()));
    if (each.length < 2) return list;
    Object.defineProperty(list, "matches", {
      get: () => each.some((one) => one.matches),
    });
    return list;
  };
  viewport({ width: 390, height: 844 });
  try {
    expect(window.matchMedia(PHONE_QUERY).matches).toBe(true);
    fresh(true);
    const view = draw();
    fireEvent.click(await view.findByRole("button", { name: SHIELD }));
    const sheet = await view.findByRole("dialog", {
      name: "Approvals in this conversation",
    });
    const mode = within(sheet).getByRole("button", { name: MODE });
    expect(mode.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(sheet).getByRole("button", { name: SKIP }));
    await waitFor(() =>
      expect(skip.written.map(({ skipApprovals }) => skipApprovals)).toEqual([
        true,
      ]),
    );
    await view.findByRole("button", { name: "Turn off Skip approvals" });
  } finally {
    window.matchMedia = own;
    viewport({ width: 1440, height: 900 });
  }
});
