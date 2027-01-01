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
import { BotProfile } from "@/components/bot-profile/profile";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import {
  DuplicateBotProvider,
  type OpenDuplicate,
  openDuplicateInMaker,
} from "@/components/bot-settings/duplicate-bot";
import { BotMakerHost } from "@/components/bots/bot-maker-host";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentProfile } from "@/lib/agents/queries";
import { closeBotMaker } from "@/lib/bot-maker";
import { queryClient } from "@/query-client";
import {
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
  lifecycleOf,
  lifecycleResponse,
  noContent,
  problemResponse,
  type SentRequest,
  sentRequest,
} from "./bots-api";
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
  }: { refuseFinish?: boolean; held?: Promise<void> } = {},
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
    if (path === BOTS_PATH && sent.method === "GET")
      return Response.json({ bots: [current], nextCursor: null });
    if (path === botOperationPath(bot.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(bot.id));
    if (path === botOperationPath(bot.id, "pin")) {
      writes.push(sent);
      current = { ...current, pinned: true };
      return noContent();
    }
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

test("Bot settings lists the Bot's rows, in the design's order, with Pin beside Close", async () => {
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
  expect(
    within(panel)
      .getByRole("link", { name: /Routines/ })
      .getAttribute("href"),
  ).toBe("/bots/growth/routines");

  // Pin sits in the header, before Close, and says what it does.
  const pin = within(panel).getByRole("button", { name: "Pin Bot" });
  expect(pin.getAttribute("aria-pressed")).toBe("false");
  const head = panel.querySelector(".side-panel-head");
  const buttons = [...(head?.querySelectorAll("button") ?? [])].map((b) =>
    b.getAttribute("aria-label"),
  );
  expect(buttons.indexOf("Pin Bot")).toBe(buttons.indexOf("Close panel") - 1);
  fireEvent.click(pin);
  await waitFor(() =>
    expect(writes.map((w) => w.path)).toContain(
      botOperationPath(BOT.id, "pin"),
    ),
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
  expect(
    within(setup)
      .getByRole("link", { name: /Edit setup/ })
      .getAttribute("href"),
  ).toBe("/bots/growth/setup");

  fireEvent.click(within(setup).getByRole("button", { name: "Back" }));
  const back = await view.findByRole("complementary", { name: "Bot settings" });
  // The Pin toggle comes back with its page.
  expect(within(back).getByRole("button", { name: "Pin Bot" })).toBeTruthy();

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
  expect(within(setup).queryByRole("link", { name: /Edit setup/ })).toBeNull();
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
  expect(
    within(setup).getByRole("link", { name: /Connected agent/ }),
  ).toBeTruthy();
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
