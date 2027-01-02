import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import userEvent from "@testing-library/user-event";
import { BotProfile } from "@/components/bot-profile/profile";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import {
  DuplicateBotProvider,
  type OpenDuplicate,
  openDuplicateInMaker,
} from "@/components/bot-settings/duplicate-bot";
import { BotMakerHost } from "@/components/bots/bot-maker-host";
import { ComputerPanelActions } from "@/components/computer/redesign-computer";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { Toaster } from "@/components/ui/toast";
import type { AgentProfile } from "@/lib/agents/queries";
import { closeBotMaker } from "@/lib/bot-maker";
import { COMPUTER_STATE_WORDS } from "@/lib/computers/state-words";
import { queryClient } from "@/query-client";
import {
  answerBotsList,
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
  handoffResponse,
  lifecycleOf,
  lifecycleResponse,
  noContent,
  problemResponse,
  resetResponse,
  type SentRequest,
  sentRequest,
} from "./bots-api";
import { OrganizationsServed } from "./organizations-served";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot settings in the new design's side panel, through the real panel and the real Bots API calls:
 * its rows, Pin, the finish picker (saved with updateBot's `finish`, shown at once, taken back with
 * the server's words when it refuses, and never written to another Bot), Setup and Duplicate Bot,
 * and what somebody who may not change the Bot sees. Today's Bot page draws none of it.
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  closeBotMaker();
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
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

/**
 * The server, for one Bot: what it reads, and each write it took. `refuseFinish` answers a finish
 * with a refusal in the server's own words.
 */
function serving(
  bot: AgentProfile,
  writes: SentRequest[],
  {
    refuseFinish = false,
    held,
    others = [],
    hidden = [],
  }: {
    refuseFinish?: boolean;
    held?: Promise<void>;
    /** The person's other Bots, listed after this one. */
    others?: AgentProfile[];
    /** The Bots the person hid from their list. */
    hidden?: AgentProfile[];
  } = {},
) {
  let current = { ...bot };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (path === "/api/v2/organizations/default/deployment")
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
      });
    if (path === botPath(bot.id) && sent.method === "GET")
      return botResponse(current);
    if (path === botPath(bot.id) && sent.method === "PATCH") {
      writes.push(sent);
      // The answer waits until the test lets it through.
      await held;
      if (refuseFinish)
        return problemResponse(403, "Only its owner can change this Bot.");
      current = { ...current, ...(sent.body as Partial<AgentProfile>) };
      return botResponse(current);
    }
    // listBots as the server answers it: by section, by search, and the hidden ones apart.
    const listed = answerBotsList(input, init, {
      visible: [current, ...others],
      hidden,
    });
    if (listed) return listed;
    // A Bot's main chat with the person, which each Bot already has.
    const main = path?.match(/\/bots\/([^/]+)\/main-conversation$/);
    if (main && sent.method === "POST") {
      writes.push(sent);
      const botId = main[1] ?? "";
      return Response.json({
        conversation: {
          id: `main-${botId}`,
          name: botId,
          botIds: [botId],
          threadId: `thread-main-${botId}`,
          active: true,
          lastMessageAt: null,
          main: true,
        },
        created: false,
      });
    }
    const shown = hidden.find(
      (other) => path === botOperationPath(other.id, "unhide"),
    );
    if (shown && sent.method === "POST") {
      writes.push(sent);
      return noContent();
    }
    if (
      (path === botOperationPath(bot.id, "hide") ||
        path === botOperationPath(bot.id, "unhide")) &&
      sent.method === "POST"
    ) {
      writes.push(sent);
      current = { ...current, hidden: path.endsWith("/hide") };
      return noContent();
    }
    if (path === botOperationPath(bot.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(bot.id));
    // Any other write is kept, so a test sees what was asked of the server.
    if (sent.method !== "GET") writes.push(sent);
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function Opener({ botId }: { botId: string }) {
  const panel = useSidePanel();
  return (
    <button
      onClick={() => openBotSettings(panel, { botId, chatId: "chat-1" })}
      type="button"
    >
      Open Bot settings
    </button>
  );
}

/** The router of the page drawn last, to read where the page is. */
let shownRouter: { state: { location: { pathname: string } } } | null = null;

function draw(botId: string, duplicate?: OpenDuplicate) {
  const page = (
    <ShellProvider>
      <SidePanelProvider>
        <Opener botId={botId} />
        <SidePanelHost />
      </SidePanelProvider>
      {/* New Bot, mounted once for the app as _app.tsx mounts it. */}
      <BotMakerHost />
    </ShellProvider>
  );
  const root = createRootRoute({
    component: () =>
      duplicate ? (
        <DuplicateBotProvider open={duplicate}>{page}</DuplicateBotProvider>
      ) : (
        page
      ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  shownRouter = router;
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

async function openPanel(view: ReturnType<typeof render>) {
  fireEvent.click(
    await view.findByRole("button", { name: "Open Bot settings" }),
  );
  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  await within(panel).findByText("Growth Analyst");
  return panel;
}

test("Bot settings lists the Bot's rows, in the design's order, with Close and no Bot pin in the header", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes);
  const view = draw(BOT.id);
  const panel = await openPanel(view);

  const active = within(panel).getByRole("switch", { name: /Active/ });
  expect(active.getAttribute("aria-checked")).toBe("true");
  const names = [...panel.querySelectorAll(".bot-settings-row b")].map(
    (b) => b.textContent,
  );
  expect(names).toEqual([
    "Active",
    "Routines",
    "Proactivity",
    "Plugins",
    "Artifacts",
    "Memory",
    "Skills",
    "Activity",
    "Setup",
    "Computer",
    "Approvals",
    "Sharing",
    "Notifications",
    "Hide from my list",
    "Explore Bots",
  ]);
  // Routines and Proactivity open the Bot's plan in the panel, not today's pages.
  expect(within(panel).queryByRole("link", { name: /Routines/ })).toBeNull();
  expect(within(panel).queryByRole("link", { name: /Proactivity/ })).toBeNull();

  expect(
    within(panel).getByRole("button", { name: "Close panel" }),
  ).toBeTruthy();
  expect(
    within(panel).queryByRole("button", { name: /^(Unpin|Pin) Bot$/ }),
  ).toBeNull();
  expect(writes).toEqual([]);
});

test("Hide from my list hides the Bot and says its work continues; Show in my list says it is back", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes);
  const view = draw(BOT.id);
  // The app's toasts, as _app.tsx mounts them once for every page.
  render(<Toaster />);
  const panel = await openPanel(view);
  const toasts = () =>
    [...document.querySelectorAll("[data-slot=toast]")].map(
      (toast) => toast.textContent,
    );

  fireEvent.click(
    within(panel).getByRole("button", { name: /Hide from my list/ }),
  );
  await waitFor(() =>
    expect(writes.map((w) => w.path)).toContain(
      botOperationPath(BOT.id, "hide"),
    ),
  );
  // The design's words (`hideBot`): hiding takes it off the list and stops none of its work.
  await waitFor(() =>
    expect(toasts().join(" ")).toContain(
      "Hidden from your list. Your work continues.",
    ),
  );

  fireEvent.click(
    await within(panel).findByRole("button", { name: /Show in my list/ }),
  );
  await waitFor(() =>
    expect(toasts().join(" ")).toContain("Back on your Bots list."),
  );
});

test("choosing a finish saves it on this Bot alone, and a refusal puts the old one back and says why", async () => {
  const writes: SentRequest[] = [];
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  serving(BOT, writes, { held });
  const view = draw(BOT.id);
  const panel = await openPanel(view);

  const orb = () =>
    within(panel).getByRole("button", { name: /^Choose orb color, / });
  const before = orb().getAttribute("aria-label");
  fireEvent.click(orb());
  expect(orb().getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(panel).getByRole("button", { name: "Gold" }));
  // Shown while the server has yet to answer.
  await waitFor(() =>
    expect(orb().getAttribute("aria-label")).toBe("Choose orb color, Gold"),
  );
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    method: "PATCH",
    path: botPath(BOT.id),
    body: { finish: "gold" },
  });
  expect(within(panel).getByRole("status").textContent).toBe(
    "Growth Analyst · Gold",
  );
  answer();
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(orb().getAttribute("aria-label")).toBe("Choose orb color, Gold");
  expect(before).not.toBe("Choose orb color, Gold");

  // Refused: the finish it had comes back, with the server's reason.
  cleanup();
  queryClient.clear();
  const refused: SentRequest[] = [];
  serving(BOT, refused, { refuseFinish: true });
  const again = draw(BOT.id);
  const second = await openPanel(again);
  const trigger = within(second).getByRole("button", {
    name: /^Choose orb color, /,
  });
  fireEvent.click(trigger);
  fireEvent.click(within(second).getByRole("button", { name: "Gold" }));
  expect((await within(second).findByRole("alert")).textContent).toContain(
    "Only its owner can change this Bot.",
  );
  await waitFor(() =>
    expect(
      within(second)
        .getByRole("button", { name: /^Choose orb color, / })
        .getAttribute("aria-label"),
    ).toBe(before),
  );
  expect(refused).toHaveLength(1);
});

test("Setup opens in the panel, Back returns to Bot settings, and Duplicate Bot opens New Bot filled in as the copy", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes);
  // The frame's own way to duplicate (frame.tsx), with New Bot mounted as the app mounts it.
  const view = draw(BOT.id, openDuplicateInMaker);
  const panel = await openPanel(view);

  fireEvent.click(within(panel).getByRole("button", { name: /Setup/ }));
  const setup = await view.findByRole("complementary", { name: "Setup" });
  expect(within(setup).getByText("Compare equal periods.")).toBeTruthy();
  expect(within(setup).queryByRole("link", { name: /Edit setup/ })).toBeNull();

  fireEvent.click(within(setup).getByRole("button", { name: "Back" }));
  const back = await view.findByRole("complementary", { name: "Bot settings" });
  expect(
    within(back).queryByRole("button", { name: /^(Unpin|Pin) Bot$/ }),
  ).toBeNull();

  fireEvent.click(within(back).getByRole("button", { name: /Setup/ }));
  const again = await view.findByRole("complementary", { name: "Setup" });
  fireEvent.click(within(again).getByRole("button", { name: /Duplicate Bot/ }));
  const name = (await view.findByLabelText("Name")) as HTMLInputElement;
  await waitFor(() => expect(name.value).toBe("Growth Analyst copy"));
  // Nothing is made until the person creates it in New Bot.
  expect(writes.filter((write) => write.method !== "GET")).toEqual([]);
});

test("a Bot the person may not change shows its orb with no picker, and Setup offers no Duplicate", async () => {
  const theirs: AgentProfile = { ...BOT, canManage: false, mine: false };
  serving(theirs, []);
  const view = draw(theirs.id, openDuplicateInMaker);
  const panel = await openPanel(view);
  expect(
    within(panel).queryByRole("button", { name: /^Choose orb color/ }),
  ).toBeNull();
  expect(
    within(panel).getByRole("img", { name: "Growth Analyst" }),
  ).toBeTruthy();

  fireEvent.click(within(panel).getByRole("button", { name: /Setup/ }));
  const setup = await view.findByRole("complementary", { name: "Setup" });
  expect(
    within(setup).queryByRole("button", { name: /Duplicate Bot/ }),
  ).toBeNull();
  expect(
    within(setup).queryByRole("button", { name: /Edit setup/ }),
  ).toBeNull();
  expect(within(setup).queryByRole("switch")).toBeNull();
});

test("a Bot connected from outside OpenBot offers no Duplicate", async () => {
  const connected: AgentProfile = {
    ...BOT,
    builtIn: false,
    endpoint: "https://agent.example/ag-ui",
    keyFromOpenBot: false,
  };
  serving(connected, []);
  const view = draw(connected.id, openDuplicateInMaker);
  const panel = await openPanel(view);
  fireEvent.click(within(panel).getByRole("button", { name: /Setup/ }));
  const setup = await view.findByRole("complementary", { name: "Setup" });
  expect(
    within(setup).queryByRole("button", { name: /Duplicate Bot/ }),
  ).toBeNull();
  fireEvent.click(
    within(setup).getByRole("button", { name: /Connected agent/ }),
  );
  await view.findByRole("complementary", { name: "Connected agent" });
  expect(shownRouter?.state.location.pathname).toBe("/");
});

/**
 * Open the row named `row` in `from`, check its page is in the panel, titled `title`, with the page
 * not moved, then go Back and return the page that comes back, titled `backTo`.
 */
async function opensInPanel(
  view: ReturnType<typeof render>,
  from: HTMLElement,
  row: string,
  title: string,
  backTo: string,
) {
  // A row that opens a page of the panel is a button, never a link away.
  expect(
    within(from).queryByRole("link", { name: new RegExp(`^${row}`) }),
  ).toBeNull();
  fireEvent.click(
    within(from).getByRole("button", { name: new RegExp(`^${row}`) }),
  );
  const page = await view.findByRole("complementary", { name: title });
  expect(page.querySelector(".bot-settings[data-page]")).toBeTruthy();
  expect(within(page).getByRole("button", { name: "Back" })).toBeTruthy();
  expect(shownRouter?.state.location.pathname).toBe("/");
  fireEvent.click(within(page).getByRole("button", { name: "Back" }));
  return [page, await view.findByRole("complementary", { name: backTo })];
}

test("every row the design opens as a page opens it in the panel, titled as the design titles it, and Back returns", async () => {
  serving(BOT, []);
  const view = draw(BOT.id);
  let panel = await openPanel(view);
  for (const [row, title] of [
    ["Plugins", "Plugins"],
    ["Artifacts", "Artifacts"],
    ["Memory", "Memory"],
    ["Skills", "Skills"],
    ["Activity", "Activity"],
    ["Setup", "Setup"],
    ["Approvals", "Approvals"],
    ["Sharing", "Sharing"],
    ["Notifications", "Notifications"],
    ["Computer", "Computer settings"],
  ] as const) {
    [, panel] = await opensInPanel(view, panel, row, title, "Bot settings");
    expect(
      within(panel).getByRole("button", { name: "Close panel" }),
    ).toBeTruthy();
  }

  // Setup's own rows open their pages too, and Back returns to Setup.
  fireEvent.click(within(panel).getByRole("button", { name: /^Setup/ }));
  let setup = await view.findByRole("complementary", { name: "Setup" });
  for (const [row, title] of [
    ["Edit setup", "Edit setup"],
    ["Default model", "Default model"],
    ["Sharing", "Sharing"],
    ["Computer", "Computer settings"],
  ] as const)
    [, setup] = await opensInPanel(view, setup, row, title, "Setup");

  // Edit setup is the Bot's name, title and instructions, in the panel.
  fireEvent.click(within(setup).getByRole("button", { name: /^Edit setup/ }));
  const identity = await view.findByRole("complementary", {
    name: "Edit setup",
  });
  expect(
    ((await within(identity).findByLabelText("Name")) as HTMLInputElement)
      .value,
  ).toBe("Growth Analyst");
});

test("Routines and Proactivity open the Bot's plan in the panel, and Back returns to Bot settings", async () => {
  serving(BOT, []);
  const view = draw(BOT.id);
  let panel = await openPanel(view);
  for (const [row, title] of [
    ["Routines", "Growth Analyst"],
    ["Proactivity", "Proactivity"],
  ] as const) {
    fireEvent.click(
      within(panel).getByRole("button", { name: new RegExp(`^${row}`) }),
    );
    const plan = await view.findByRole("complementary", { name: title });
    if (row === "Routines")
      await waitFor(() =>
        expect(
          within(plan)
            .getByRole("tab", { name: "Routines" })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
    // In place: the page under the panel stays where it was.
    expect(shownRouter?.state.location.pathname).toBe("/");
    fireEvent.click(within(plan).getByRole("button", { name: "Back" }));
    panel = await view.findByRole("complementary", { name: "Bot settings" });
  }
});

test("Approvals' Connector actions opens Plugins in the panel, and Back returns to Approvals", async () => {
  serving(BOT, []);
  const view = draw(BOT.id);
  const panel = await openPanel(view);
  fireEvent.click(within(panel).getByRole("button", { name: /^Approvals/ }));
  const approvals = await view.findByRole("complementary", {
    name: "Approvals",
  });
  // The setting for every Bot is a page of Settings.
  expect(
    within(approvals)
      .getByRole("link", { name: /Approval mode/ })
      .getAttribute("href"),
  ).toBe("/settings/approvals");
  await opensInPanel(
    view,
    approvals,
    "Connector actions",
    "Plugins",
    "Approvals",
  );
});

test("Notifications sets how much of the Bot's work reaches you, on the Bot's lifecycle", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes);
  const view = draw(BOT.id);
  const panel = await openPanel(view);
  fireEvent.click(
    within(panel).getByRole("button", { name: /^Notifications/ }),
  );
  const page = await view.findByRole("complementary", {
    name: "Notifications",
  });
  const level = await within(page).findByRole("combobox", {
    name: "Notifications from Growth Analyst",
  });
  await waitFor(() => expect(level.hasAttribute("data-disabled")).toBe(false));
  expect(level.textContent).toBe("Everything");
  const person = userEvent.setup({ document });
  await person.click(level);
  await person.click(
    await view.findByRole("option", { name: "Only when it needs me" }),
  );
  await waitFor(() =>
    expect(
      writes.find((write) =>
        write.path.endsWith(`/people/me/bot-notification-settings/${BOT.id}`),
      ),
    ).toMatchObject({ body: { notify: "needs_input" } }),
  );
});

const SALES: AgentProfile = {
  ...BOT,
  id: "sales",
  name: "Sales",
  roleDescription: "Opportunities, accounts and pipeline",
  avatarSeed: "s",
  pinned: true,
};
const OPS: AgentProfile = {
  ...BOT,
  id: "ops",
  name: "Operations",
  roleDescription: "Vendors and purchasing",
  avatarSeed: "o",
  hidden: true,
};

test("Explore Bots opens in the panel: the person's Bots, their hidden ones with Show, New Bot, and a Bot opens its chat", async () => {
  const writes: SentRequest[] = [];
  serving(BOT, writes, { others: [SALES], hidden: [OPS] });
  const view = draw(BOT.id);
  const panel = await openPanel(view);

  const [, back] = await opensInPanel(
    view,
    panel,
    "Explore Bots",
    "Explore Bots",
    "Bot settings",
  );
  fireEvent.click(
    within(back as HTMLElement).getByRole("button", { name: /^Explore Bots/ }),
  );
  const explore = await view.findByRole("complementary", {
    name: "Explore Bots",
  });

  // Each Bot: its name over what it does, and a pin where it is pinned.
  const growth = await within(explore).findByRole("button", {
    name: /^Growth Analyst/,
  });
  expect(growth.textContent).toContain("Signups, activation and retention");
  const sales = within(explore).getByRole("button", { name: /^Sales/ });
  expect(sales.textContent).toContain("Opportunities, accounts and pipeline");
  expect(sales.querySelector("[data-pin-mark]")).toBeTruthy();
  expect(growth.querySelector("[data-pin-mark]")).toBeNull();
  // A hidden Bot waits under the list, not in it.
  expect(
    within(explore).getByText("Operations").closest("[data-explore-bots]"),
  ).toBeNull();

  // Show puts it back in the person's list.
  fireEvent.click(within(explore).getByText("Hidden · 1"));
  fireEvent.click(
    await within(explore).findByRole("button", { name: "Show Operations" }),
  );
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      botOperationPath(OPS.id, "unhide"),
    ),
  );

  // New Bot opens New Bot over the page, which stays where it is.
  fireEvent.click(within(explore).getByRole("button", { name: "New Bot" }));
  await view.findByRole("dialog");
  expect(shownRouter?.state.location.pathname).toBe("/");
  closeBotMaker();

  // Pressing a Bot opens its chat and closes the panel.
  fireEvent.click(
    within(
      await view.findByRole("complementary", { name: "Explore Bots" }),
    ).getByRole("button", { name: /^Sales/ }),
  );
  await waitFor(() =>
    expect(shownRouter?.state.location.pathname).toBe("/channel/main-sales"),
  );
  expect(
    view.queryByRole("complementary", { name: "Explore Bots" }),
  ).toBeNull();
});

test("Explore Bots lists today's sections, and its search finds Bots across them, hidden ones too", async () => {
  const SHARED: AgentProfile = {
    ...BOT,
    id: "legal",
    name: "Legal Review",
    roleDescription: "Contracts",
    avatarSeed: "l",
    mine: false,
    canManage: false,
  };
  const INCLUDED: AgentProfile = {
    ...BOT,
    id: "guide",
    name: "OpenBot Guide",
    roleDescription: "How OpenBot works",
    avatarSeed: "h",
    mine: false,
    systemOwned: true,
  };
  serving(BOT, [], { others: [SALES, SHARED, INCLUDED], hidden: [OPS] });
  const view = draw(BOT.id);
  const panel = await openPanel(view);
  const [, back] = await opensInPanel(
    view,
    panel,
    "Explore Bots",
    "Explore Bots",
    "Bot settings",
  );
  fireEvent.click(
    within(back as HTMLElement).getByRole("button", { name: /^Explore Bots/ }),
  );
  const explore = await view.findByRole("complementary", {
    name: "Explore Bots",
  });
  const section = (name: string) =>
    within(explore).getByRole("region", { name });
  await within(explore).findByRole("region", { name: "Pinned" });
  expect(
    within(section("Pinned")).getByRole("button", { name: /^Sales/ }),
  ).toBeTruthy();
  expect(
    within(section("Yours")).getByRole("button", { name: /^Growth Analyst/ }),
  ).toBeTruthy();
  expect(
    within(section("Shared with you")).getByRole("button", {
      name: /^Legal Review/,
    }),
  ).toBeTruthy();
  expect(
    within(section("Included with OpenBot")).getByRole("button", {
      name: /^OpenBot Guide/,
    }),
  ).toBeTruthy();

  // The search asks the server, and finds a hidden Bot as well as a shown one.
  const search = within(explore).getByRole("searchbox", {
    name: "Search Bots",
  });
  const person = userEvent.setup({ document: view.container.ownerDocument });
  await person.type(search, "op");
  await waitFor(() =>
    expect(
      within(explore).queryByRole("region", { name: "Pinned" }),
    ).toBeNull(),
  );
  await within(explore).findByRole("button", { name: /^OpenBot Guide/ });
  expect(
    within(
      await within(explore).findByRole("region", { name: "Hidden" }),
    ).getByRole("button", { name: /^Operations/ }),
  ).toBeTruthy();
  expect(
    within(explore).queryByRole("button", { name: /^Growth Analyst/ }),
  ).toBeNull();

  await person.type(search, "zzz");
  await waitFor(() =>
    expect(
      within(explore).queryByRole("button", { name: /^OpenBot Guide/ }),
    ).toBeNull(),
  );
  expect(within(explore).queryByRole("region")).toBeNull();
});

test("without the new design, today's Bot page draws none of Bot settings", async () => {
  serving(BOT, []);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <BotProfile agent={BOT} /> }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("switch", { name: "Active" });
  expect(view.container.querySelector(".bot-settings")).toBeNull();
  expect(view.queryByRole("button", { name: /^Choose orb color/ })).toBeNull();
  expect(view.queryByRole("button", { name: "Pin Bot" })).toBeNull();
});

const COMPUTER = `/api/v2/organizations/default/computers/${BOT.id}`;

/** A site this Bot's browser was signed in to, early today. */
const SIGNED_IN_AT = (() => {
  const today = new Date();
  today.setHours(0, 5, 0, 0);
  return today.toISOString();
})();

const ME_PATH = "/api/v2/organizations/default/people/me";

/**
 * The server for Bot settings plus the Bot's computer: off (`absent`) or in a state and activity a
 * test names, its browser signed in to one site, and one saved copy. Sign out, Restore and Wake
 * answer as the server does, and each write is kept.
 *
 * What today's Computer page has beyond the design's frame is served only where a test asks for it:
 * `desktop`, this OpenBot inside OpenBot Desktop with one folder the Bot may read (else a hosted
 * OpenBot, which gives no Bot a folder); `windows`, the person's Windows computer; `removing`, the
 * computer losing its files in a few days; `admin`, the person reading an admin, with the Bot's
 * computer in Admin's list. The conversation's Files and links are served, empty.
 */
function servingComputer(
  bot: AgentProfile,
  writes: SentRequest[],
  {
    state = "absent",
    activity = "idle",
    desktop = false,
    windows = false,
    removing = false,
    admin = false,
    pausable = true,
    paused = false,
    refusePause,
    logins = [],
    copies = [{ id: "copy-1", takenAt: "2026-12-30T03:00:00Z", kind: "daily" }],
    windowsComputers,
    windowsReads = [],
  }: {
    /**
     * The deployment's `windowsComputers`: whether this OpenBot has Windows computers at all. Left
     * out, the deployment doesn't say, as a server older than it answers.
     */
    windowsComputers?: boolean;
    /** Each read of the person's Windows computer (getWindowsComputer), as it was sent. */
    windowsReads?: SentRequest[];
    /** The computer's saved copies, as listWorkspaceSnapshots answers them. */
    copies?: { id: string; takenAt: string; kind: string }[];
    state?: string;
    activity?: string;
    desktop?: boolean;
    windows?: boolean;
    removing?: boolean;
    admin?: boolean;
    /** What getComputer says of pausing: this person may (their own computer), and it is paused. */
    pausable?: boolean;
    paused?: boolean;
    /** pauseComputer refuses as the spec's 409 does: others share the computer, or it is in use. */
    refusePause?: "shared" | "inUse";
    /** The person's saved logins for the sites this Bot signed in to (listSavedLogins with botId). */
    logins?: { id: string; origin: string; username: string }[];
  } = {},
) {
  serving(bot, writes);
  const rest = globalThis.fetch;
  let saved = logins.map((login) => ({
    ...login,
    createdAt: "2026-12-20T10:00:00Z",
    updatedAt: "2026-12-20T10:00:00Z",
    lastUsedAt: null,
  }));
  const status = () => ({
    botId: bot.id,
    state,
    activity: {
      state: activity,
      since: activity === "idle" ? null : "2026-12-31T10:00:00Z",
      conversation: null,
    },
    pausable,
    paused,
  });
  let signIns = [{ site: "https://folio.example", signedInAt: SIGNED_IN_AT }];
  let restore: unknown = null;
  let grants = desktop
    ? [
        {
          id: "grant-1",
          botId: bot.id,
          actorId: "dana",
          displayName: "Reports",
          ownerName: "Dana Fresh",
        },
      ]
    : [];
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString();
  // Dana's one organization, as the server lists it (organizations-served.ts).
  const organizations = new OrganizationsServed(
    [
      {
        id: "default",
        slug: "acme",
        name: "Acme",
        role: admin ? "owner" : "member",
      },
    ],
    { canCreate: true },
  );
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    const listed = organizations.answer(sent.path, { method: sent.method });
    if (listed) return Response.json(listed);
    if (path === "/api/v2/organizations/default/deployment")
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
        botComputers: true,
        botBrowserSignIns: true,
        conversationFiles: true,
        ...(windowsComputers === undefined ? {} : { windowsComputers }),
      });
    if (path === ME_PATH)
      return Response.json({
        person: {
          id: "dana",
          email: "dana@example.com",
          name: "Dana Fresh",
          needsName: false,
          image: null,
          role: admin ? "admin" : "member",
          onboarding: null,
        },
        openbotVersion: "main-20261231-1",
      });
    if (path === `${ME_PATH}/host-access` && sent.method === "GET")
      return Response.json({
        connected: true,
        desktop,
        grants,
        pending: [],
      });
    if (path === `${ME_PATH}/host-access/grants` && sent.method === "POST") {
      writes.push(sent);
      const grant = {
        id: "grant-2",
        botId: bot.id,
        actorId: "dana",
        displayName: "Invoices",
        ownerName: "Dana Fresh",
      };
      grants = [...grants, grant];
      return Response.json(grant);
    }
    if (path.startsWith(`${ME_PATH}/host-access/grants/`)) {
      writes.push(sent);
      const id = path.slice(`${ME_PATH}/host-access/grants/`.length);
      grants = grants.filter((grant) => grant.id !== id);
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v2/organizations/default/windows-computer") {
      windowsReads.push(sent);
      return windows
        ? Response.json({
            available: true,
            connected: true,
            enrolled: true,
            control: null,
            recording: { active: false },
          })
        : new Response(null, { status: 404 });
    }
    if (path === `${COMPUTER}/retention`)
      return Response.json({
        computer: `bot:${bot.id}`,
        removeUnusedAfterDays: 30,
        unusedSince: removing ? inDays(-25) : null,
        removesAt: removing ? inDays(5) : null,
        removedAt: null,
      });
    if (path === "/api/v2/organizations/default/computers")
      return Response.json({
        computers: [
          {
            computer: `bot:${bot.id}`,
            kind: "bot",
            botId: bot.id,
            running: false,
            startedAt: null,
          },
        ],
        isolation: "per-person",
        nextCursor: null,
      });
    if (path === "/api/v2/organizations/default/conversations/chat-1/files")
      return Response.json({ items: [], nextCursor: null });
    if (path === COMPUTER && sent.method === "GET")
      return Response.json(status());
    if (path === `${COMPUTER}/pause`) {
      writes.push(sent);
      if (refusePause)
        return Response.json(
          refusePause === "shared"
            ? {
                type: "https://open.bot/errors/conflict",
                title: "The request conflicts with the current state.",
                status: 409,
                detail:
                  "Everyone who uses this Bot shares its computer, so one person can't pause it. An admin can stop it on the Computers page.",
                code: "CONFLICT",
                category: "conflict",
                retryable: false,
              }
            : {
                type: "https://open.bot/errors/computer-in-use",
                title: "This computer is in use.",
                status: 409,
                detail:
                  "Finish the current session before changing this computer.",
                code: "COMPUTER_IN_USE",
                category: "conflict",
                retryable: true,
              },
          {
            status: 409,
            headers: { "Content-Type": "application/problem+json" },
          },
        );
      // Paused: the Bot's browser closes, its files stay.
      paused = true;
      state = "absent";
      return Response.json(status());
    }
    if (path === `${COMPUTER}/resume`) {
      writes.push(sent);
      // Resuming never starts it: it starts on the Bot's next action.
      paused = false;
      return Response.json(status());
    }
    if (path === `${ME_PATH}/saved-logins` && sent.method === "GET") {
      const botId = new URL(sent.path, "http://x").searchParams.get("botId");
      return Response.json({
        savedLogins: botId === bot.id ? saved : [],
        passwordManager: true,
        nextCursor: null,
      });
    }
    if (path.startsWith(`${ME_PATH}/saved-logins/`)) {
      writes.push(sent);
      const id = path.slice(`${ME_PATH}/saved-logins/`.length);
      saved = saved.filter((login) => login.id !== id);
      return new Response(null, { status: 204 });
    }
    if (path === `${COMPUTER}/browser/sign-ins` && sent.method === "GET")
      return Response.json({ signIns });
    if (path === `${COMPUTER}/browser/sign-ins/sign-out`) {
      writes.push(sent);
      const { site } = sent.body as { site: string };
      signIns = signIns.filter((signIn) => signIn.site !== site);
      return Response.json({ signIns });
    }
    if (path === `${COMPUTER}/workspace-snapshots`)
      return Response.json({
        computer: "person:dana",
        available: true,
        canRestore: true,
        snapshots: copies,
        restore,
      });
    if (path === `${COMPUTER}/restore`) {
      writes.push(sent);
      restore = {
        id: "restore-1",
        snapshotId: "copy-1",
        snapshotTakenAt: "2026-12-30T03:00:00Z",
        beforeSnapshotId: null,
        state: "running",
        startedAt: "2026-12-31T10:00:00Z",
        finishedAt: null,
        error: null,
      };
      return Response.json(restore);
    }
    return rest(input, init);
  }) as unknown as typeof fetch;
}

/** Open Bot settings, then its Computer row, and return Computer settings in the panel. */
async function openComputerSettingsPage(view: ReturnType<typeof render>) {
  const panel = await openPanel(view);
  fireEvent.click(within(panel).getByRole("button", { name: /^Computer/ }));
  const page = await view.findByRole("complementary", {
    name: "Computer settings",
  });
  expect(
    page.querySelector('.bot-settings[data-page="computer"]'),
  ).toBeTruthy();
  // Opened in the panel: the page beside it stays where it was.
  expect(shownRouter?.state.location.pathname).toBe("/");
  return page;
}

test("Computer settings opens in the panel with how the computer stands: off on its own, with nothing to resume", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes);
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);

  // Off on its own is off, not paused: it starts on the Bot's next action, so nothing resumes it.
  const open = await within(page).findByRole("button", {
    name: new RegExp(`^Open computer\\s*${COMPUTER_STATE_WORDS.off}`),
  });
  expect(open).toBeTruthy();
  expect(
    within(page).queryByRole("button", { name: /^Resume computer/ }),
  ).toBeNull();
  expect(
    within(page).getByText(
      "Files and sign-ins on this computer carry across chats.",
    ),
  ).toBeTruthy();
  // A hosted OpenBot gives no Bot a folder, and Windows computers are off: neither is drawn.
  expect(within(page).queryByText("Folders on this computer")).toBeNull();
  expect(
    within(page).queryByRole("switch", {
      name: "Work on your Windows computer",
    }),
  ).toBeNull();

  expect(writes.filter((write) => write.method !== "GET")).toEqual([]);

  // Back returns to Bot settings.
  fireEvent.click(within(page).getByRole("button", { name: "Back" }));
  await view.findByRole("complementary", { name: "Bot settings" });
});

/*
 * WHERE THIS OPENBOT HAS NO WINDOWS COMPUTERS, NOTHING ASKS FOR ONE. Every open of Computer settings
 * read the person's Windows computer and got a 404: the only way the app learned there were none.
 * The deployment says so now (`windowsComputers`), and the read is asked only where it doesn't say
 * false: a server older than it is asked as before.
 */
test("where the deployment says there are no Windows computers, Computer settings never asks for one", async () => {
  const writes: SentRequest[] = [];
  const windowsReads: SentRequest[] = [];
  servingComputer(BOT, writes, {
    state: "ready",
    windowsComputers: false,
    windowsReads,
  });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*Ready/ });
  await settleReactWork();

  expect(
    within(page).queryByRole("switch", {
      name: "Work on your Windows computer",
    }),
  ).toBeNull();
  expect(windowsReads).toEqual([]);
});

test("where the deployment says there are Windows computers, or doesn't say, Computer settings reads the person's and offers it", async () => {
  for (const windowsComputers of [true, undefined]) {
    const writes: SentRequest[] = [];
    const windowsReads: SentRequest[] = [];
    servingComputer(BOT, writes, {
      state: "ready",
      windows: true,
      windowsComputers,
      windowsReads,
    });
    const view = draw(BOT.id);
    const page = await openComputerSettingsPage(view);
    expect(
      await within(page).findByRole("switch", {
        name: "Work on your Windows computer",
      }),
    ).toBeTruthy();
    expect(
      within(page).getByRole("link", { name: /Open your Windows computer/ }),
    ).toBeTruthy();
    // Asked, and read again while there is one (every few seconds), so at least once.
    expect({ windowsComputers, asked: windowsReads.length > 0 }).toEqual({
      windowsComputers,
      asked: true,
    });
    closeBotMaker();
    cleanup();
    queryClient.clear();
    globalThis.fetch = originalFetch;
  }
});

test("Pause computer pauses the Bot's computer for the person, and Resume computer resumes it without starting it", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes, { state: "ready" });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*Ready/ });

  fireEvent.click(
    await within(page).findByRole("button", { name: /^Pause computer/ }),
  );
  await waitFor(() =>
    expect(
      writes.find((write) => write.path === `${COMPUTER}/pause`),
    ).toMatchObject({ method: "POST" }),
  );
  expect(
    writes.find((write) => write.path === `${COMPUTER}/pause`)?.key,
  ).toBeTruthy();
  // The server's flag says paused: the row says so, and offers Resume in Pause's place.
  await within(page).findByRole("button", {
    name: /^Open computer\s*Paused/,
  });
  expect(
    within(page).queryByRole("button", { name: /^Pause computer/ }),
  ).toBeNull();

  fireEvent.click(
    within(page).getByRole("button", { name: /^Resume computer/ }),
  );
  await waitFor(() =>
    expect(
      writes.find((write) => write.path === `${COMPUTER}/resume`),
    ).toMatchObject({ method: "POST" }),
  );
  // Resumed, it stays off until the Bot next needs it, never started from here.
  await within(page).findByRole("button", {
    name: new RegExp(`^Open computer\\s*${COMPUTER_STATE_WORDS.off}`),
  });
  await within(page).findByRole("button", { name: /^Pause computer/ });
  expect(writes.some((write) => write.path.endsWith("/wake"))).toBe(false);
});

test("Pause says the server's own words when it refuses: others share the computer, or it is in use", async () => {
  for (const [refusePause, said] of [
    [
      "shared",
      "Everyone who uses this Bot shares its computer, so one person can't pause it. An admin can stop it on the Computers page.",
    ],
    ["inUse", "Finish the current session before changing this computer."],
  ] as const) {
    cleanup();
    queryClient.clear();
    globalThis.fetch = originalFetch;
    servingComputer(BOT, [], { state: "ready", refusePause });
    const view = draw(BOT.id);
    const page = await openComputerSettingsPage(view);
    fireEvent.click(
      await within(page).findByRole("button", { name: /^Pause computer/ }),
    );
    expect((await within(page).findByRole("alert")).textContent).toBe(said);
    // Nothing changed: it still stands as it did, with Pause to try again.
    within(page).getByRole("button", { name: /^Open computer\s*Ready/ });
  }
});

test("Pause shows only where the server says the person may pause it, and only while nothing uses the computer", async () => {
  for (const options of [
    { state: "ready", pausable: false },
    { state: "ready", activity: "working" },
    { state: "ready", activity: "held" },
  ]) {
    cleanup();
    queryClient.clear();
    globalThis.fetch = originalFetch;
    servingComputer(BOT, [], options);
    const view = draw(BOT.id);
    const page = await openComputerSettingsPage(view);
    await within(page).findByRole("button", { name: /^Open computer\s*\S/ });
    await settleReactWork();
    expect(
      within(page).queryByRole("button", { name: /^Pause computer/ }),
    ).toBeNull();
  }
});

test("the logins saved for the sites this Bot signed in to are listed, and Forget removes one from the Vault, asked in the page", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes, {
    state: "ready",
    logins: [
      { id: "login-1", origin: "https://www.folio.example", username: "dana" },
    ],
  });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  const row = await within(page).findByRole("button", {
    name: /^folio\.example\s*dana/,
  });
  // Never a password: the site and the username, nothing else.
  expect(row.textContent).not.toMatch(/password/i);
  fireEvent.click(row);
  const forget = within(page).getByRole("group", {
    name: "Forget your login for folio.example?",
  });
  expect(writes.filter((write) => write.method !== "GET")).toEqual([]);
  fireEvent.click(within(forget).getByRole("button", { name: "Forget" }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path.endsWith("/saved-logins/login-1")),
    ).toMatchObject({ method: "DELETE" }),
  );
  // Gone from the Bot's list at once, and the section with it.
  await waitFor(() =>
    expect(within(page).queryByText("Saved logins")).toBeNull(),
  );
});

test("Sign out and Restore ask in the page, as the design does, and write through today's calls", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes, { state: "ready" });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*Ready/ });

  // Sign out: asked in place of the row, then written with the site's address.
  fireEvent.click(
    await within(page).findByRole("button", { name: /^folio\.example/ }),
  );
  const signOut = within(page).getByRole("group", {
    name: "Sign out of folio.example?",
  });
  expect(writes.filter((write) => write.method !== "GET")).toEqual([]);
  fireEvent.click(within(signOut).getByRole("button", { name: "Sign out" }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path.endsWith("/sign-ins/sign-out")),
    ).toMatchObject({
      method: "POST",
      body: { site: "https://folio.example" },
    }),
  );
  await within(page).findByText("No sites signed in.");

  // Restore: Cancel asks nothing of the server; Restore it restores that copy.
  const copy = () =>
    within(page).getByRole("button", { name: /Saved automatically/ });
  fireEvent.click(copy());
  fireEvent.click(
    within(
      within(page).getByRole("group", { name: "Restore this copy?" }),
    ).getByRole("button", { name: "Cancel" }),
  );
  expect(within(page).queryByRole("group")).toBeNull();
  fireEvent.click(copy());
  // The confirm says, in today's words, that the whole computer goes back, for every Bot on it.
  const asked = within(page).getByRole("group", { name: "Restore this copy?" });
  expect(asked.textContent).toContain("for every Bot that runs on it");
  expect(asked.textContent).toContain("so you can undo this");
  fireEvent.click(within(asked).getByRole("button", { name: "Restore it" }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path.endsWith("/restore")),
    ).toMatchObject({ method: "POST", body: { snapshotId: "copy-1" } }),
  );
  // The restore under way is said, and the copies wait for it.
  await within(page).findByRole("status");
  await waitFor(() => expect(copy().hasAttribute("disabled")).toBe(true));
});

/*
 * What today's Computer page says beside its sign-ins and saved copies is said here too: what signing
 * out doesn't do, how copies are kept, and that there are none yet, rather than no section at all.
 */
test("Signed in says what signing out leaves alone, and Saved copies says how copies are kept, even before the first", async () => {
  servingComputer(BOT, [], { state: "ready", copies: [] });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^folio\.example/ });
  expect(
    within(page).getByText(/^Signing out of a site doesn't sign the Bot out/),
  ).toBeTruthy();
  expect(
    await within(page).findByRole("heading", { name: "Saved copies" }),
  ).toBeTruthy();
  expect(
    within(page).getByText(/once a day and keeps the last 7\./),
  ).toBeTruthy();
  expect(within(page).getByText(/^No saved copies yet\./)).toBeTruthy();
  expect(
    within(page).queryByRole("button", { name: /Saved automatically/ }),
  ).toBeNull();
});

test("while a Bot is using the computer, Sign out and Restore ask nothing and change nothing, and there is no Resume", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes, { state: "ready", activity: "working" });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*In use/ });
  fireEvent.click(
    await within(page).findByRole("button", { name: /^folio\.example/ }),
  );
  fireEvent.click(
    await within(page).findByRole("button", { name: /Saved automatically/ }),
  );
  expect(within(page).queryByRole("group")).toBeNull();
  expect(
    within(page).queryByRole("button", { name: "Resume computer" }),
  ).toBeNull();
  expect(writes.filter((write) => write.method !== "GET")).toEqual([]);
});

test("an isolated Bot's Computer settings says who shares its computer", async () => {
  const isolated: AgentProfile = {
    ...BOT,
    isolated: true,
    isolationActive: true,
  };
  servingComputer(isolated, []);
  const view = draw(isolated.id);
  const page = await openComputerSettingsPage(view);
  expect(
    await within(page).findByText(
      "People who use Growth Analyst share this computer, including files and sign-ins.",
    ),
  ).toBeTruthy();
});

test("the computer panel's settings button opens the same Computer settings, with Back to the computer", async () => {
  servingComputer(BOT, []);
  function OpenComputerPanel() {
    const panel = useSidePanel();
    return (
      <button
        onClick={() =>
          panel.open(
            { name: "computer", view: null, chat: "chat-1", bot: BOT.id },
            "Computer",
            <p>The screen</p>,
            { actions: <ComputerPanelActions botId={BOT.id} /> },
          )
        }
        type="button"
      >
        Open the computer
      </button>
    );
  }
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <OpenComputerPanel />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Open the computer" }),
  );
  const computer = await view.findByRole("complementary", { name: "Computer" });
  // A button that opens a page of the panel, never a link to today's Computer page.
  expect(
    within(computer).queryByRole("link", { name: "Computer settings" }),
  ).toBeNull();
  fireEvent.click(
    within(computer).getByRole("button", { name: "Computer settings" }),
  );
  const page = await view.findByRole("complementary", {
    name: "Computer settings",
  });
  await within(page).findByRole("button", { name: /^Open computer/ });
  expect(router.state.location.pathname).toBe("/");
  fireEvent.click(within(page).getByRole("button", { name: "Back" }));
  await view.findByRole("complementary", { name: "Computer" });
});

test("Files and links opens the conversation's list in the side panel, with Back to Computer settings", async () => {
  servingComputer(BOT, []);
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  // A press that opens a panel, not a link away to the conversation.
  expect(
    within(page).queryByRole("link", { name: /Files and links/ }),
  ).toBeNull();
  fireEvent.click(
    await within(page).findByRole("button", { name: /^Files and links/ }),
  );
  const files = await view.findByRole("complementary", {
    name: "Files and links",
  });
  // Nothing in it yet: the list says so, and the rows after it still offer a way on.
  await waitFor(() =>
    expect(files.querySelector("[data-slot=files-empty]")).not.toBeNull(),
  );
  within(files).getByRole("link", { name: "All artifacts" });
  expect(shownRouter?.state.location.pathname).toBe("/");
  fireEvent.click(within(files).getByRole("button", { name: "Back" }));
  await view.findByRole("complementary", { name: "Computer settings" });
});

test("everything today's Computer page has is in Computer settings too, each writing through today's call", async () => {
  const writes: SentRequest[] = [];
  servingComputer(BOT, writes, {
    state: "ready",
    desktop: true,
    windows: true,
    removing: true,
    admin: true,
  });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*Ready/ });

  // The computer is about to lose its files: said under how it stands.
  expect(
    await within(page).findByText(
      /This computer's files and browser sign-ins will be removed on/,
    ),
  ).toBeTruthy();

  // Its folders on this computer: Revoke asks in the page, then revokes that folder.
  fireEvent.click(
    await within(page).findByRole("button", { name: /^Reports/ }),
  );
  const revoke = within(page).getByRole("group", {
    name: "Revoke Growth Analyst's access to Reports?",
  });
  fireEvent.click(within(revoke).getByRole("button", { name: "Revoke" }));
  await waitFor(() =>
    expect(
      writes.find((write) =>
        write.path.endsWith("/host-access/grants/grant-1"),
      ),
    ).toMatchObject({ method: "DELETE" }),
  );
  // Choose folder asks OpenBot Desktop for one for this Bot.
  fireEvent.click(within(page).getByRole("button", { name: /^Choose folder/ }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path.endsWith("/host-access/grants")),
    ).toMatchObject({ method: "POST", body: { botId: BOT.id } }),
  );
  await within(page).findByRole("button", { name: /^Invoices/ });

  // Its Windows computer: the switch saves the Bot's computer alone.
  const onWindows = await within(page).findByRole("switch", {
    name: "Work on your Windows computer",
  });
  expect(onWindows.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(onWindows);
  await waitFor(() =>
    expect(
      writes.find(
        (write) => write.method === "PATCH" && write.path === botPath(BOT.id),
      ),
    ).toMatchObject({ body: { computer: "windows" } }),
  );
  await waitFor(() =>
    expect(onWindows.getAttribute("aria-checked")).toBe("true"),
  );

  // For an admin, the Bot's computer in Admin, where its stop, reset and update are asked.
  const inAdmin = await within(page).findByRole("link", {
    name: /No browser running/,
  });
  expect(inAdmin.getAttribute("href")).toBe(
    "/admin/computers/bot%3Agrowth?bot=growth",
  );
});

test("a person who isn't an admin sees no computers in Admin in Computer settings", async () => {
  servingComputer(BOT, [], { state: "ready", admin: false });
  const view = draw(BOT.id);
  const page = await openComputerSettingsPage(view);
  await within(page).findByRole("button", { name: /^Open computer\s*Ready/ });
  await settleReactWork();
  expect(within(page).queryByText("Its computer")).toBeNull();
  expect(
    within(page)
      .queryAllByRole("link")
      .filter((link) =>
        link.getAttribute("href")?.startsWith("/admin/computers"),
      ),
  ).toEqual([]);
});

/*
 * WHAT TODAY'S BOT PAGE HAS AND THE DESIGN DOESN'T DRAW, KEPT IN BOT SETTINGS: Reset and Delete (today's
 * Manage), which other Bots it may ask (today's Setup), Allowed models (today's dialog under Default
 * model), the Connected agent's Agent URL and Key (today's screens of their own), whose the Bot is, the
 * shared-account notice, System owned, and where a Bot can have a computer of its own. Each opens in
 * the panel with the page beside it unmoved, writes through today's call, and a question page's Cancel
 * writes nothing.
 */

const ORGANIZATION = "/api/v2/organizations/default";

/**
 * The server for Bot settings plus what Setup's kept pages read and write: which Bots it may ask
 * (with a grant written at `/grants/bot:<id>`), what a reset would delete and the reset itself, the
 * Bot's removal, its key's removal, its allowed models, and a shared account it can't use yet.
 */
function servingSetup(
  bot: AgentProfile,
  writes: SentRequest[],
  {
    edition = "team",
    botAdmin = false,
    hostedSignIn = false,
    canGrant = true,
    reachable = [SALES.id],
    sharedApp = false,
  }: {
    edition?: "team" | "personal";
    botAdmin?: boolean;
    hostedSignIn?: boolean;
    canGrant?: boolean;
    reachable?: string[];
    sharedApp?: boolean;
  } = {},
) {
  serving(bot, writes, { others: [SALES] });
  const rest = globalThis.fetch;
  let key = bot.hasAuth;
  const granted = [...reachable];
  let allowed: { allowed: "all" | "some"; models: string[] } = {
    allowed: "some",
    models: ["openai/gpt-6.1-terra"],
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (path === `${ORGANIZATION}/deployment`)
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition,
        partialBotChanges: true,
        redesign: true,
        botAdmin,
        hostedSignIn,
      });
    if (path === botOperationPath(bot.id, "handoff"))
      return handoffResponse({ canGrant, reachable: [...granted] });
    // readBots: the Bots named, as the server reads them.
    const listed = answerBotsList(input, init, { visible: [bot, SALES] });
    if (listed && path === `${BOTS_PATH}/read`) return listed;
    const grants = `${botPath(bot.id)}/grants/`;
    if (path?.startsWith(grants)) {
      writes.push(sent);
      const ref = decodeURIComponent(path.slice(grants.length)).replace(
        /^bot:/,
        "",
      );
      if (sent.method === "DELETE") granted.splice(granted.indexOf(ref), 1);
      else granted.push(ref);
      return sent.method === "PUT"
        ? Response.json({ kind: "bot", ref, botId: bot.id })
        : noContent();
    }
    if (path === botOperationPath(bot.id, "reset")) {
      const { validateOnly } = sent.body as { validateOnly: boolean };
      if (!validateOnly) writes.push(sent);
      return resetResponse(
        { conversations: 3, routines: 1, sharedConversationsKept: 1 },
        validateOnly,
      );
    }
    if (path === botPath(bot.id) && sent.method === "DELETE") {
      writes.push(sent);
      return noContent();
    }
    if (path === `${botPath(bot.id)}/remove-key`) {
      writes.push(sent);
      key = false;
      return botResponse({ ...bot, hasAuth: key });
    }
    if (path === `${botPath(bot.id)}/models`) {
      if (sent.method === "PUT") {
        writes.push(sent);
        allowed = sent.body as typeof allowed;
        allowed.models ??= [];
      }
      return Response.json({
        botId: bot.id,
        defaultModel: null,
        chosenHere: true,
        ...allowed,
      });
    }
    if (path === `${ORGANIZATION}/settings/apps`)
      return Response.json({ lockedDown: sharedApp });
    if (path === `${botPath(bot.id)}/shared-use`)
      return Response.json({
        apps: sharedApp
          ? [
              {
                serverId: "hubspot",
                title: "HubSpot",
                approval: null,
                needed: "read",
                covered: false,
              },
            ]
          : [],
        pending: [],
      });
    if (path === `${ORGANIZATION}/shared-use-requests`) {
      writes.push(sent);
      return Response.json({ id: "request-1" }, { status: 201 });
    }
    return rest(input, init);
  }) as unknown as typeof fetch;
}

/** The rows' titles on a page of the panel, in order. */
function rowTitles(page: HTMLElement): (string | null)[] {
  return [...page.querySelectorAll(".bot-settings-row b")].map(
    (b) => b.textContent,
  );
}

/** Open Bot settings, then Setup, and return Setup in the panel. */
async function openSetup(view: ReturnType<typeof render>) {
  const panel = await openPanel(view);
  fireEvent.click(within(panel).getByRole("button", { name: /^Setup/ }));
  return view.findByRole("complementary", { name: "Setup" });
}

/** What the app asked the server to change, as method and address. */
const changes = (writes: SentRequest[]) =>
  writes
    .filter((write) => write.method !== "GET")
    .map((write) => `${write.method} ${write.path}`);

test("Setup ends with Bots it can ask after Default model, then Reset Bot and Delete Bot, each a page of the panel", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes);
  const view = draw(BOT.id);
  let setup = await openSetup(view);
  await within(setup).findByRole("button", { name: /^Bots it can ask/ });
  const titles = rowTitles(setup);
  expect(titles.indexOf("Bots it can ask")).toBe(
    titles.indexOf("Default model") + 1,
  );
  expect(titles.slice(-2)).toEqual(["Reset Bot", "Delete Bot"]);
  // A change that can't be undone is drawn as one, and never as a link away.
  for (const name of [/^Reset Bot/, /^Delete Bot/])
    expect(
      within(setup).getByRole("button", { name }).getAttribute("data-tone"),
    ).toBe("danger");

  for (const [row, title] of [
    ["Bots it can ask", "Bots it can ask"],
    ["Reset Bot", "Reset Bot?"],
    ["Delete Bot", "Delete Bot?"],
  ] as const)
    [, setup] = await opensInPanel(view, setup, row, title, "Setup");
  // Opening and leaving them asked nothing of the server.
  expect(changes(writes)).toEqual([]);
});

test("Bots it can ask switches a Bot off through today's grant, in the panel", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes);
  const view = draw(BOT.id);
  const setup = await openSetup(view);
  fireEvent.click(
    await within(setup).findByRole("button", { name: /^Bots it can ask/ }),
  );
  const page = await view.findByRole("complementary", {
    name: "Bots it can ask",
  });
  const sales = await within(page).findByRole("switch", {
    name: "Let this Bot ask Sales",
  });
  await userEvent.setup({ document }).click(sales);
  await waitFor(() =>
    expect(changes(writes)).toEqual([
      `DELETE ${botPath(BOT.id)}/grants/${encodeURIComponent("bot:sales")}`,
    ]),
  );
  expect(shownRouter?.state.location.pathname).toBe("/");
});

test("Reset Bot lists what a reset deletes first, Cancel writes nothing, and Delete and reset resets through today's call", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes);
  const view = draw(BOT.id);
  let setup = await openSetup(view);
  fireEvent.click(within(setup).getByRole("button", { name: /^Reset Bot/ }));
  let page = await view.findByRole("complementary", { name: "Reset Bot?" });
  // The server's counts, one line for each kind with something in it.
  await waitFor(() =>
    expect(within(page).getAllByRole("listitem")).toHaveLength(2),
  );
  fireEvent.click(within(page).getByRole("button", { name: "Cancel" }));
  setup = await view.findByRole("complementary", { name: "Setup" });
  expect(changes(writes)).toEqual([]);

  fireEvent.click(within(setup).getByRole("button", { name: /^Reset Bot/ }));
  page = await view.findByRole("complementary", { name: "Reset Bot?" });
  const confirm = await within(page).findByRole("button", {
    name: "Delete and reset",
  });
  await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(
      writes.find((write) => write.path === botOperationPath(BOT.id, "reset")),
    ).toMatchObject({ method: "POST", body: { validateOnly: false } }),
  );
  // Done is said, and Close goes back to Setup.
  await within(page).findByRole("status");
  fireEvent.click(within(page).getByRole("button", { name: "Close" }));
  await view.findByRole("complementary", { name: "Setup" });
});

test("Delete Bot asks first, Cancel writes nothing, and Delete deletes the Bot through today's call and closes the panel", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes);
  const view = draw(BOT.id);
  let setup = await openSetup(view);
  fireEvent.click(within(setup).getByRole("button", { name: /^Delete Bot/ }));
  let page = await view.findByRole("complementary", { name: "Delete Bot?" });
  fireEvent.click(within(page).getByRole("button", { name: "Cancel" }));
  setup = await view.findByRole("complementary", { name: "Setup" });
  expect(changes(writes)).toEqual([]);

  fireEvent.click(within(setup).getByRole("button", { name: /^Delete Bot/ }));
  page = await view.findByRole("complementary", { name: "Delete Bot?" });
  fireEvent.click(within(page).getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(changes(writes)).toEqual([`DELETE ${botPath(BOT.id)}`]),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("complementary", { name: "Delete Bot?" }),
    ).toBeNull(),
  );
  // The conversation beside it stays where it was.
  expect(shownRouter?.state.location.pathname).toBe("/");
});

test("somebody who may not manage the Bot can reset what it has with them, but has no Delete, and no Bots it can ask with nothing to read", async () => {
  const theirs: AgentProfile = { ...BOT, canManage: false, mine: false };
  servingSetup(theirs, [], { canGrant: false, reachable: [] });
  const view = draw(theirs.id);
  const setup = await openSetup(view);
  await within(setup).findByRole("button", { name: /^Reset Bot/ });
  expect(
    within(setup).queryByRole("button", { name: /^Delete Bot/ }),
  ).toBeNull();
  expect(
    within(setup).queryByRole("button", { name: /^Bots it can ask/ }),
  ).toBeNull();
});

test("Allowed models opens from the Default model page, for whoever may choose them where Bot Admin is offered, and saves through today's call", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes, { botAdmin: true });
  const view = draw(BOT.id);
  const setup = await openSetup(view);
  fireEvent.click(
    within(setup).getByRole("button", { name: /^Default model/ }),
  );
  const model = await view.findByRole("complementary", {
    name: "Default model",
  });
  const row = await within(model).findByRole("button", {
    name: /^Allowed models/,
  });
  fireEvent.click(row);
  const page = await view.findByRole("complementary", {
    name: "Allowed models",
  });
  expect(shownRouter?.state.location.pathname).toBe("/");
  const person = userEvent.setup({ document });
  await person.click(
    await within(page).findByRole("radio", { name: /All accessible models/ }),
  );
  await person.click(within(page).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(
      writes.find((write) => write.path === `${botPath(BOT.id)}/models`),
    ).toMatchObject({ method: "PUT", body: { allowed: "all" } }),
  );
  // Saved, it goes back to Default model.
  await view.findByRole("complementary", { name: "Default model" });
});

test("without Bot Admin, the Default model page offers no Allowed models", async () => {
  servingSetup(BOT, []);
  const view = draw(BOT.id);
  const setup = await openSetup(view);
  fireEvent.click(
    within(setup).getByRole("button", { name: /^Default model/ }),
  );
  const model = await view.findByRole("complementary", {
    name: "Default model",
  });
  await within(model).findByRole("link", { name: /^AI providers/ });
  expect(
    within(model).queryByRole("button", { name: /^Allowed models/ }),
  ).toBeNull();
});

const CONNECTED: AgentProfile = {
  ...BOT,
  builtIn: false,
  endpoint: "https://agent.example/ag-ui",
  keyFromOpenBot: false,
  hasAuth: true,
};

test("the Connected agent's Agent URL and Key open in the panel, not today's screens, and save through today's update", async () => {
  const writes: SentRequest[] = [];
  servingSetup(CONNECTED, writes);
  const view = draw(CONNECTED.id);
  const setup = await openSetup(view);
  fireEvent.click(
    within(setup).getByRole("button", { name: /^Connected agent/ }),
  );
  let agent = await view.findByRole("complementary", {
    name: "Connected agent",
  });
  // Rows that open pages here, never links to /setup/agent-url or /setup/key.
  expect(within(agent).queryAllByRole("link")).toEqual([]);

  fireEvent.click(within(agent).getByRole("button", { name: /^Agent URL/ }));
  const url = await view.findByRole("complementary", { name: "Agent URL" });
  const field = (await within(url).findByLabelText(
    "Agent URL",
  )) as HTMLInputElement;
  expect(field.value).toBe("https://agent.example/ag-ui");
  const person = userEvent.setup({ document });
  await person.clear(field);
  await person.type(field, "https://agent.example/v2");
  await person.click(within(url).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(changes(writes)).toEqual([`PATCH ${botPath(CONNECTED.id)}`]),
  );
  expect(JSON.stringify(writes[0]?.body)).toContain("https://agent.example/v2");
  agent = await view.findByRole("complementary", { name: "Connected agent" });

  fireEvent.click(within(agent).getByRole("button", { name: /^Key/ }));
  const key = await view.findByRole("complementary", { name: "Key" });
  await person.type(await within(key).findByLabelText("Key"), "Bearer new");
  await person.click(within(key).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(changes(writes)).toHaveLength(2));
  expect(writes[1]).toMatchObject({ method: "PATCH" });
  expect(JSON.stringify(writes[1]?.body)).toContain("Bearer new");
  await view.findByRole("complementary", { name: "Connected agent" });
  expect(shownRouter?.state.location.pathname).toBe("/");
});

test("Remove key asks on a page of its own: Cancel writes nothing, Remove removes it and returns to Connected agent", async () => {
  const writes: SentRequest[] = [];
  servingSetup(CONNECTED, writes);
  const view = draw(CONNECTED.id);
  const setup = await openSetup(view);
  fireEvent.click(
    within(setup).getByRole("button", { name: /^Connected agent/ }),
  );
  const agent = await view.findByRole("complementary", {
    name: "Connected agent",
  });
  fireEvent.click(within(agent).getByRole("button", { name: /^Key/ }));
  let key = await view.findByRole("complementary", { name: "Key" });
  const remove = () => within(key).getByRole("button", { name: /^Remove key/ });
  expect(remove().getAttribute("data-tone")).toBe("danger");
  fireEvent.click(remove());
  let page = await view.findByRole("complementary", { name: "Remove key?" });
  fireEvent.click(within(page).getByRole("button", { name: "Cancel" }));
  key = await view.findByRole("complementary", { name: "Key" });
  expect(changes(writes)).toEqual([]);

  fireEvent.click(remove());
  page = await view.findByRole("complementary", { name: "Remove key?" });
  fireEvent.click(within(page).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(changes(writes)).toEqual([
      `POST ${botPath(CONNECTED.id)}/remove-key`,
    ]),
  );
  await view.findByRole("complementary", { name: "Connected agent" });
});

test("Bot settings says whose the Bot is, and a shared account it can't use yet with the button that asks an admin", async () => {
  const writes: SentRequest[] = [];
  servingSetup(BOT, writes, { sharedApp: true });
  const view = draw(BOT.id);
  const panel = await openPanel(view);
  expect(panel.querySelector('[data-testid="bot-whose"]')).toBeTruthy();
  const ask = await within(panel).findByRole("button", {
    name: "Request approval for HubSpot",
  });
  // Above Plugins.
  const plugins = within(panel).getByRole("button", { name: /^Plugins/ });
  expect(
    ask.compareDocumentPosition(plugins) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(ask);
  await waitFor(() =>
    expect(
      writes.find(
        (write) => write.path === `${ORGANIZATION}/shared-use-requests`,
      ),
    ).toMatchObject({
      method: "POST",
      body: { botId: BOT.id, serverId: "hubspot", reason: "publish" },
    }),
  );
});

test("a Bot that comes with OpenBot says so under its instructions, and has no Isolated switch", async () => {
  const system: AgentProfile = { ...BOT, systemOwned: true };
  servingSetup(system, []);
  const view = draw(system.id);
  const setup = await openSetup(view);
  expect(setup.querySelector("[data-system-owned]")).toBeTruthy();
  expect(
    within(setup).queryByRole("switch", { name: "Isolated computer" }),
  ).toBeNull();
});

test("in the personal edition Setup has no Isolated switch and says where a Bot can have a computer of its own", async () => {
  servingSetup(BOT, [], { edition: "personal" });
  const view = draw(BOT.id);
  const setup = await openSetup(view);
  expect(
    await within(setup).findByRole("button", { name: /OpenBot for Business/ }),
  ).toBeTruthy();
  expect(
    within(setup).queryByRole("switch", { name: "Isolated computer" }),
  ).toBeNull();
  expect(
    within(setup).queryByRole("button", { name: /^Bots it can ask/ }),
  ).toBeNull();
  // Whose it is is a team edition's question.
  const panelBack = within(setup).getByRole("button", { name: "Back" });
  fireEvent.click(panelBack);
  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  expect(panel.querySelector('[data-testid="bot-whose"]')).toBeNull();
});

test("on OpenBot Cloud, where a Bot can't have a computer of its own, Setup says so with the OpenBot for Business link", async () => {
  servingSetup(BOT, [], { hostedSignIn: true });
  const view = draw(BOT.id);
  const setup = await openSetup(view);
  expect(
    within(setup).getByRole("switch", { name: "Isolated computer" }),
  ).toBeTruthy();
  expect(
    await within(setup).findByRole("button", { name: /OpenBot for Business/ }),
  ).toBeTruthy();
});
