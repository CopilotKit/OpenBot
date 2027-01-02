import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentChannel } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOT'S MAIN CHAT IS "CHAT WITH {BOT}"; A SUBTHREAD LEADS BACK TO IT.
 *
 * The design's heading: a main chat is named "Chat with {Bot}", and what shows is the Bot's name, a
 * button to its settings. A subthread is headed by its own title, with "Back to {Bot}" before it,
 * which opens the main chat. With the redesign off, or in a conversation that is neither, nothing is
 * drawn and the screen keeps today's heading.
 */
beforeAll(() => {
  // A desktop window, where the side panel stands beside the chat.
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: "teal" };

function channel(overrides: Partial<AgentChannel>): AgentChannel {
  return {
    id: "conversation",
    // As the server answers: a one-Bot conversation is named by its Bot, and titled by its summary.
    name: "Ledger",
    summary: "Pricing page draft",
    agentIds: [LEDGER.id],
    threadId: "thread",
    active: true,
    lastMessageAt: null,
    ...overrides,
  } as AgentChannel;
}

/**
 * Draw the heading, in the new design's frame when `inFrame`. In the frame, resolves once the panel
 * views the frame warms have loaded, as on a person's page before they press (./panel-views.ts).
 */
async function draw(chat: AgentChannel, on = true, inFrame = false) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    on,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
  const heading = <MainChatHeading bot={LEDGER} channel={chat} />;
  const root = createRootRoute({
    // In the new design's frame, with its side panel, as the app draws a main chat.
    component: () =>
      inFrame ? (
        <ShellProvider>
          <SidePanelProvider>
            {heading}
            <SidePanelHost />
          </SidePanelProvider>
        </ShellProvider>
      ) : (
        heading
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
  if (inFrame) await panelViewsLoaded();
  return view;
}

test("outside the new design's frame, the Bot's name links to its settings page", async () => {
  const view = await draw(channel({ id: "main-ledger", main: true }));
  const heading = await view.findByRole("heading", {
    name: "Chat with Ledger",
  });
  const settings = view.getByRole("link", { name: "Ledger settings" });
  expect(heading.contains(settings)).toBe(true);
  expect(settings.getAttribute("href")).toBe("/bots/ledger/settings");
  expect(view.queryByRole("link", { name: /Back to/ })).toBeNull();
});

test("in the new design's frame, the Bot's name opens Bot settings in the side panel", async () => {
  const realFetch = globalThis.fetch;
  // The panel reads the Bot; nothing here serves it, which the panel shows as it would.
  globalThis.fetch = (async () =>
    new Response(null, { status: 404 })) as unknown as typeof fetch;
  try {
    const view = await draw(
      channel({ id: "main-ledger", main: true }),
      true,
      true,
    );
    const settings = await view.findByRole("button", {
      name: "Ledger settings",
    });
    expect(settings.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(settings);
    await view.findByRole("complementary", { name: "Bot settings" });
    await waitFor(() =>
      expect(settings.getAttribute("aria-expanded")).toBe("true"),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a subthread is headed by its title, with Back to its Bot opening the main chat", async () => {
  const view = await draw(channel({ originConversationId: "main-ledger" }));
  await view.findByRole("heading", { name: "Pricing page draft" });
  const back = view.getByRole("link", { name: "Back to Ledger" });
  expect(back.getAttribute("href")).toBe("/channel/main-ledger");
  // A phone's swipe in from the left edge goes where Back goes (lib/phone/edge-back.ts).
  expect(back.hasAttribute("data-phone-back")).toBe(true);
});

test("the Bot's orb in the heading is drawn in the finish it saved", async () => {
  document.documentElement.dataset.redesign = "";
  try {
    for (const chat of [
      channel({ id: "main-ledger", main: true }),
      channel({ originConversationId: "main-ledger" }),
    ]) {
      const view = await draw(chat);
      const orb = await view.findByRole("img", { name: "Ledger" });
      expect(orb.getAttribute("data-palette")).toBe("teal");
      cleanup();
    }
  } finally {
    delete document.documentElement.dataset.redesign;
  }
});

test("with the redesign off, or in an ordinary conversation, it draws nothing", async () => {
  const off = await draw(channel({ main: true }), false);
  await settleReactWork();
  expect(off.queryByRole("heading")).toBeNull();
  cleanup();
  const plain = await draw(channel({}));
  await settleReactWork();
  expect(plain.queryByRole("heading")).toBeNull();
});
