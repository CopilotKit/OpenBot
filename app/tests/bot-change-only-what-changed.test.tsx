import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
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
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentKeys,
  agentQueryOptions,
} from "@/lib/agents/queries";
import {
  getGetBotMockHandler,
  getUpdateBotMockHandler,
} from "@/lib/api/generated/bots/bots.msw";
import type { UpdateBotRequest } from "@/lib/api/generated/model";
import {
  getGetDeploymentMockHandler,
  getGetDeploymentResponseMock,
} from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { botSetupRoutes } from "./bot-setup-route";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A change to a Bot sends only what the person changed.
 *
 * Reported dogfooding (the same lost update on a routine): a page open in two tabs, tab A changes one
 * field and saves, tab B changes another and saves, and tab A's change is gone. Tab B's save sent
 * every field, the ones nobody touched filled in from what tab B had read before tab A saved. Every
 * major API's partial update sends and keeps only the changed fields (Google AIP-134, Microsoft
 * Graph, GitHub, Notion, Stripe), and so does a change to a Bot now, where the server says it takes
 * one (`partialBotChanges`).
 *
 * The server is the spec's own: the MSW handlers Orval generates beside the client. Its PATCH changes
 * only the fields it is sent and keeps every other one, as the real server does, and the GET answers
 * with what it holds. Tab A is the app's own change from a second cache, as a second tab has; tab B
 * is the Setup page itself.
 */

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: false,
  id: "expense-review",
  name: "Expense Review",
  title: "Finance",
  roleDescription: "Review receipts.",
  avatarSeed: "expense-review",
  visibility: "private",
  endpoint: null,
  builtIn: false,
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

const TAB_A_DOES = "Check receipts against the travel policy.";

let stored: AgentProfile = BOT;
let patches: UpdateBotRequest[] = [];
/** Whether the server says it takes a change naming only what changes. */
let offers = true;
/** While set, the deployment answer waits for it: the page's data still loading. */
let deploymentHeld: Promise<void> | null = null;
let releaseDeployment = () => {};

const server = setupServer(
  getGetDeploymentMockHandler(async () => {
    await deploymentHeld;
    return {
      ...getGetDeploymentResponseMock(),
      edition: "team",
      partialBotChanges: offers ? true : undefined,
    };
  }),
  getGetBotMockHandler(() => ({ bot: stored })),
  getUpdateBotMockHandler(async ({ request }) => {
    const body = await request.json();
    patches.push(body);
    // As the server does: a field the change leaves out keeps the value stored.
    stored = {
      ...stored,
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.roleDescription === undefined
        ? {}
        : { roleDescription: body.roleDescription }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(typeof body.ownInstructions === "string"
        ? { ownInstructions: body.ownInstructions, ownInstructionsInUse: true }
        : {}),
    };
    return { bot: stored };
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  stored = BOT;
  patches = [];
  offers = true;
  releaseDeployment();
  deploymentHeld = null;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** Tab B: the Bot's Setup page, opened now. */
async function openTabB() {
  const rootRoute = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/bots/${BOT.id}/setup`] }),
    routeTree: rootRoute.addChildren(botSetupRoutes(rootRoute)),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByLabelText("Name");
  await settleReactWork();
  return view;
}

/** Tab A, a cache of its own: opens the Bot, changes what it does, and saves. */
async function tabAChangesWhatItDoes() {
  const tabA = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  await tabA.fetchQuery(deploymentCapabilitiesQueryOptions());
  await tabA.fetchQuery(agentQueryOptions(BOT.id));
  await new MutationObserver(tabA, updateAgentMutationOptions(tabA)).mutate({
    agentId: BOT.id,
    input: { roleDescription: TAB_A_DOES },
  });
  tabA.clear();
}

/** In tab B, rename the Bot and press the form's Save. */
async function tabBRenames(view: Awaited<ReturnType<typeof openTabB>>) {
  const name = view.getByLabelText("Name");
  const user = userEvent.setup({ document: name.ownerDocument, delay: null });
  await user.clear(name);
  await user.type(name, "Expense Desk");
  await act(async () => {
    fireEvent.click(
      within(name.closest("form") as HTMLElement).getByRole("button", {
        name: "Save",
      }),
    );
  });
  await settleReactWork();
}

test("a rename from a tab opened before another tab's change keeps that change", async () => {
  const view = await openTabB();
  await tabAChangesWhatItDoes();
  expect(patches).toEqual([{ roleDescription: TAB_A_DOES }]);
  // Tab B has not read the Bot again: it still shows what it does as it opened.
  expect(
    (view.getByLabelText("What it does") as HTMLTextAreaElement).value,
  ).toBe(BOT.roleDescription);

  await tabBRenames(view);

  // Tab B sent the name alone, and what tab A saved is what the Bot does.
  expect(patches).toHaveLength(2);
  expect(patches[1]).toEqual({ name: "Expense Desk" });
  expect(stored).toMatchObject({
    name: "Expense Desk",
    roleDescription: TAB_A_DOES,
    title: BOT.title,
    visibility: BOT.visibility,
  });
  // And tab B now shows the Bot as the server has it.
  expect(
    (view.getByLabelText("What it does") as HTMLTextAreaElement).value,
  ).toBe(TAB_A_DOES);
});

test("a tab that read the Bot again after the other tab's change still sends only the name", async () => {
  const view = await openTabB();
  await tabAChangesWhatItDoes();
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: agentKeys.all });
  });
  // The read can finish before the second tab renders the new value. Read the field by its label:
  // a Bot with no instructions of its own shows What it does in Instructions too, so the value alone
  // names two fields.
  await waitFor(() =>
    expect(view.getByLabelText("What it does")).toHaveProperty(
      "value",
      TAB_A_DOES,
    ),
  );

  await tabBRenames(view);

  expect(patches[1]).toEqual({ name: "Expense Desk" });
  expect(stored.roleDescription).toBe(TAB_A_DOES);
});

/*
 * What a Bot does and what it is told are two fields, changed apart, as a GPT's Description and its
 * Instructions are. Before updateBot took `ownInstructions`, a Bot other than the starter had only
 * What it does, so its own instructions could not be changed from Setup at all.
 */
test("a What it does edit sends What it does alone, and an Instructions edit sends the instructions alone", async () => {
  stored = {
    ...BOT,
    ownInstructions: "Cite the receipt for every amount.",
    ownInstructionsInUse: true,
  };
  const view = await openTabB();
  const user = userEvent.setup({ document, delay: null });
  const press = async (label: string, value: string) => {
    const field = await view.findByLabelText(label);
    await user.clear(field);
    await user.type(field, value);
    await act(async () => {
      fireEvent.click(
        within(field.closest("form") as HTMLElement).getByRole("button", {
          name: "Save",
        }),
      );
    });
    await settleReactWork();
  };

  await press("What it does", "Review travel receipts.");
  expect(patches).toEqual([{ roleDescription: "Review travel receipts." }]);
  expect(stored.ownInstructions).toBe("Cite the receipt for every amount.");

  await press("Instructions", "Cite the receipt and its date.");
  expect(patches[1]).toEqual({
    ownInstructions: "Cite the receipt and its date.",
  });
  expect(stored.roleDescription).toBe("Review travel receipts.");
});

/*
 * A rename pressed while the deployment answer is still on its way. Before, the app took the server
 * for an older one that needs every field, and sent the visibility the page had read: a Bot a
 * teammate had just made private went back to everyone. The save now waits for the answer, then
 * sends the name alone.
 */
test("a rename pressed while the page loads never sends back who the Bot is for", async () => {
  stored = { ...BOT, visibility: "public" };
  deploymentHeld = new Promise((resolve) => {
    releaseDeployment = resolve;
  });
  const view = await openTabB();
  // A teammate makes it just theirs, after this page read it as everyone's.
  stored = { ...stored, visibility: "private" };

  await tabBRenames(view);

  // Nothing is sent before the server has said how it takes a change.
  expect(patches).toEqual([]);
  await act(async () => {
    releaseDeployment();
  });
  await settleReactWork();

  expect(patches).toEqual([{ name: "Expense Desk" }]);
  expect(stored).toMatchObject({ name: "Expense Desk", visibility: "private" });
});

/*
 * Saving only "What it does" on a Bot whose form also holds its instructions (the starter Bot's
 * Setup) sends what it does alone: the instructions the form read stay out of the body, so the
 * server keeps them as it holds them (reported on staging, 1 January 2027, as a save of What it
 * does wiping a new Bot's instructions).
 */
test("saving only what a Bot does never sends its instructions", async () => {
  stored = { ...BOT, instructions: "Keep every answer to three bullets." };
  const view = await openTabB();
  expect(
    (view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe("Keep every answer to three bullets.");
  const does = view.getByLabelText("What it does");
  const user = userEvent.setup({ document: does.ownerDocument, delay: null });
  await user.clear(does);
  await user.type(does, "Checks receipts.");
  await act(async () => {
    fireEvent.click(
      within(does.closest("form") as HTMLElement).getByRole("button", {
        name: "Save",
      }),
    );
  });
  await settleReactWork();

  expect(patches).toEqual([{ roleDescription: "Checks receipts." }]);
});

/*
 * A server older than partialBotChanges needs the name, title, what it does and visibility on every
 * change, and refuses one without them. There a change still sends all four, as the Bot was last
 * read, so a save keeps working against every server a released app may meet.
 */
test("against a server that needs every field, a change still sends all four", async () => {
  offers = false;
  const view = await openTabB();

  await tabBRenames(view);

  expect(patches).toEqual([
    {
      name: "Expense Desk",
      title: BOT.title,
      roleDescription: BOT.roleDescription,
      visibility: BOT.visibility,
    },
  ]);
});
