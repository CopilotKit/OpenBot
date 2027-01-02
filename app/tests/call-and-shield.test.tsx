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
import type { ReactNode } from "react";
import { ConversationApprovals } from "@/components/approvals/skip-approvals";
import { HeaderCallButton } from "@/components/channels/header-call";
import {
  type CallSlot,
  createCallSlot,
  usePublishCall,
} from "@/components/channels/voice-call-slot";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import { conversationSkipQueryOptions } from "@/lib/approvals";
import type { AgentChannel } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { useVoiceCall } from "@/lib/voice/use-voice-call";
import { queryClient } from "@/query-client";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * CALL IN A CONVERSATION'S HEAD, AND THE APPROVALS SHIELD IN ITS BOX (the new design).
 *
 * Call is drawn from one rule (`usePublishCall`): while the server offers calls (the deployment's
 * `voice`, a voice provider set up), a Bot conversation's head has Call, and on the narrowest phones,
 * where the head has no room, its options do. A server without calls offers Call nowhere, so staging
 * without a voice provider shows none, as it should.
 *
 * The box keeps its approvals shield in every conversation, as the design draws it: Skip approvals
 * where it can be on, and why not where it can't. Today's box keeps it only where it can be on.
 *
 * The window is 360px wide: the narrowest phone, where Call is also offered in the options.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 360,
    height: 780,
  });
  // A phone's browser has a microphone to ask for; happy-dom has none. Never called here: no call starts.
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => Promise.reject(new Error("not in a test")) },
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

const LEDGER = { id: "ledger", name: "Ledger" };
const THREAD = "thread-main";
const MAIN = {
  id: "main-ledger",
  name: "Ledger",
  agentIds: [LEDGER.id],
  threadId: THREAD,
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

let skip = new SkipApprovalsServer(() => LEDGER.id);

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
    if (method === "GET" && url.split("?")[0]?.endsWith("/routines"))
      return Response.json({ routines: [] });
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function offered(voice: boolean) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    voice,
  } satisfies DeploymentCapabilities);
}

function draw(page: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <UndoProvider>
              {page}
              <SidePanelHost />
            </UndoProvider>
          </SidePanelProvider>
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

/** The Bot conversation's call, published to the head exactly as channel-chat.tsx publishes it. */
function Chat({ slot }: { slot: CallSlot }) {
  const call = useVoiceCall({
    channelId: MAIN.id,
    disabled: false,
    askAgent: async () => "",
    context: () => "",
    anchorMessageId: () => null,
  });
  usePublishCall(slot, call, {
    name: LEDGER.name,
    seed: LEDGER.id,
    finish: null,
    taskRunning: false,
  });
  return null;
}

/** A Bot conversation's head as the channel route draws it: Call, then the options. */
function Head({ slot }: { slot: CallSlot }) {
  return (
    <>
      <Chat slot={slot} />
      <HeaderCallButton slot={slot} />
      <ConversationOptions bot={LEDGER} callSlot={slot} channel={MAIN} />
    </>
  );
}

async function optionsRows(view: ReturnType<typeof draw>) {
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  const menu = await view.findByRole("menu", { name: "Chat options" });
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-action") ?? "");
}

test("the test's window is the narrowest phone's", () => {
  expect(window.innerWidth).toBe(360);
  expect(window.matchMedia("(max-width: 379px)").matches).toBe(true);
});

for (const voice of [true, false])
  test(`Call is in a Bot conversation's head, and in its options on the narrowest phone, only ${voice ? "while" : "never while"} the server offers calls`, async () => {
    serve();
    offered(voice);
    const slot = createCallSlot();
    const view = draw(<Head slot={slot} />);
    if (voice) {
      const call = await view.findByRole("button", { name: "Call" });
      expect(call.hasAttribute("disabled")).toBe(false);
      expect(slot.get().call?.name).toBe(LEDGER.name);
      expect(await optionsRows(view)).toContain("call");
    } else {
      const rows = await optionsRows(view);
      await settleReactWork();
      expect(view.queryByRole("button", { name: "Call" })).toBeNull();
      expect(slot.get().call).toBeNull();
      expect(rows).not.toContain("call");
    }
  });

test("a chat that leaves takes its Call out of the head", async () => {
  serve();
  offered(true);
  const slot = createCallSlot();
  const view = draw(<Head slot={slot} />);
  await view.findByRole("button", { name: "Call" });
  view.unmount();
  expect(slot.get().call).toBeNull();
});

function Box() {
  return <ConversationApprovals threadId={THREAD} />;
}

const SHIELD = /^Approvals: /;

for (const available of [true, false, undefined])
  test(`the new design's box keeps its approvals shield ${available === true ? "with Skip approvals to choose" : available === false ? "where the organization has Skip approvals off, and says so" : "on a server without Skip approvals, and says so"}`, async () => {
    skip = new SkipApprovalsServer(() => LEDGER.id);
    skip.available = available;
    serve();
    offered(false);
    document.documentElement.setAttribute("data-redesign", "");
    const view = draw(<Box />);
    const shield = await view.findByRole("button", { name: SHIELD });
    expect(shield.getAttribute("data-slot")).toBe("composer-approvals");
    fireEvent.click(shield);
    const menu = await view.findByRole("menu");
    const choices = within(menu).getAllByRole("menuitemradio");
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=skip-approvals-unavailable]") ===
          null,
      ).toBe(available === true),
    );
    // The mode the Bots work in and Skip approvals are always there; Skip approvals can be chosen
    // only where it can be on (approvals-menu.test.tsx).
    expect(choices).toHaveLength(2);
    expect(choices[1]?.getAttribute("aria-disabled") === "true").toBe(
      available !== true,
    );
    expect(
      within(menu).getByRole("menuitem", { name: "Change your approval mode" }),
    ).toBeDefined();
  });

test("today's box offers no approvals shield where Skip approvals can't be on", async () => {
  skip = new SkipApprovalsServer(() => LEDGER.id);
  skip.available = false;
  serve();
  offered(false);
  const view = draw(<Box />);
  // Judged once the conversation's read has come back and said Skip approvals can't be on.
  await waitFor(() =>
    expect(
      queryClient.getQueryData(conversationSkipQueryOptions(THREAD).queryKey)
        ?.available,
    ).toBe(false),
  );
  await settleReactWork();
  expect(view.queryByRole("button", { name: SHIELD })).toBeNull();
});
