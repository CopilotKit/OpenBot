import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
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
import { agentFormSchema } from "@/lib/agents/form";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  getGetBotMockHandler,
  getUpdateBotMockHandler,
} from "@/lib/api/generated/bots/bots.msw";
import {
  updateBotBodyInstructionsMax,
  updateBotBodyRoleDescriptionMax,
} from "@/lib/api/generated/bots/bots.zod";
import type { UpdateBotRequest } from "@/lib/api/generated/model";
import {
  deploymentCapabilitiesQueryOptions,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  botSetupRoutes,
  loadSetupDeployment,
  setupDeployment,
} from "./bot-setup-route";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's instructions run to 5000 characters on its Setup page.
 *
 * Seen dogfooding: instructions were capped at 1000 characters, which cut short the standing rules
 * a person wrote for a Bot. "What it does" is what a Bot made in OpenBot runs on, so it is its
 * instructions; the starter Bot's own Instructions row takes the same.
 *
 * The server is the spec's own: the MSW handlers Orval generates beside the client. The PATCH
 * handler keeps what it was sent and the GET answers with it.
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

/** Typing 10,000 characters a key at a time takes seconds on a busy runner. */
const TYPING = 60_000;

let stored: AgentProfile = BOT;
let patches: UpdateBotRequest[] = [];

const server = setupServer(
  // A server requiring the full Bot must receive the latest title, even on a rename.
  setupDeployment("full"),
  getGetBotMockHandler(() => ({ bot: stored })),
  getUpdateBotMockHandler(async ({ request }) => {
    const body = await request.json();
    patches.push(body);
    stored = {
      ...stored,
      name: body.name ?? stored.name,
      title: body.title ?? stored.title,
      // As the server keeps it: a field the change leaves out stays as stored.
      roleDescription: body.roleDescription ?? stored.roleDescription,
      // On the starter Bot, ownInstructions do what instructions do.
      ...(typeof body.ownInstructions === "string"
        ? {
            ownInstructions: body.ownInstructions,
            ownInstructionsInUse: true,
            ...(stored.instructions === undefined
              ? {}
              : { instructions: body.ownInstructions }),
          }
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
beforeEach(loadSetupDeployment);
afterEach(() => {
  server.resetHandlers();
  cleanup();
  queryClient.clear();
  stored = BOT;
  patches = [];
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw(bot: AgentProfile) {
  stored = bot;
  const rootRoute = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/bots/${bot.id}/setup`],
    }),
    routeTree: rootRoute.addChildren(botSetupRoutes(rootRoute)),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/**
 * Open a row's own screen from Setup (or, with `row` null, use the field on Setup itself), type
 * `value` in place of what its field holds, and press Save.
 */
async function save(
  view: ReturnType<typeof draw>,
  row: RegExp | null,
  label: string,
  value: string,
) {
  if (row) {
    const link = await view.findByRole("link", { name: row });
    await act(async () => {
      fireEvent.click(link);
    });
  }
  const field = await view.findByLabelText(label);
  const form = field.closest("form") as HTMLElement;
  const user = userEvent.setup({ document: field.ownerDocument, delay: null });
  await user.clear(field);
  await user.type(field, value);
  await act(async () => {
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
  });
  await settleReactWork();
  return form;
}

test("the form holds a Bot's instructions to the API's limit", () => {
  expect(updateBotBodyRoleDescriptionMax).toBe(5000);
  expect(updateBotBodyInstructionsMax).toBe(5000);
  const { roleDescription, instructions } = agentFormSchema.shape;
  for (const field of [roleDescription, instructions.unwrap()]) {
    expect(field.safeParse("r".repeat(4999)).success).toBe(true);
    expect(field.safeParse("r".repeat(5000)).success).toBe(true);
    expect(field.safeParse("r".repeat(5001)).success).toBe(false);
  }
});

test(
  "What it does saves 5000 characters, and 5001 is refused with nothing sent",
  async () => {
    const view = draw(BOT);
    const most = `${"Check every receipt. ".repeat(238)}Done.`.slice(0, 5000);
    expect(most).toHaveLength(5000);

    const tooLong = await save(view, null, "What it does", `${most}!`);
    expect(within(tooLong).getByRole("alert").textContent).toBe(
      "What it does must be 5000 characters or fewer.",
    );
    expect(patches).toEqual([]);
    // Still in the field, with what was typed: Save again with fewer.

    await save(view, null, "What it does", most);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.roleDescription).toBe(most);
    expect(stored.roleDescription).toBe(most);
  },
  TYPING,
);

test(
  "the starter Bot's Instructions save 5000 characters, and 5001 is refused",
  async () => {
    const view = draw({ ...BOT, instructions: "Help with everyday work." });
    const most = "i".repeat(5000);

    const tooLong = await save(view, null, "Instructions", `${most}i`);
    expect(within(tooLong).getByRole("alert").textContent).toBe(
      "Instructions must be 5000 characters or fewer.",
    );
    expect(patches).toEqual([]);
    // Still in the field, with what was typed: Save again with fewer.

    await save(view, null, "Instructions", most);
    await waitFor(() => expect(patches).toHaveLength(1));
    // Sent as what the Bot is told, the one field every Bot's Instructions use.
    expect(patches[0]?.ownInstructions).toBe(most);
  },
  TYPING,
);

test(
  "Name and Title are edited in place and sent together with one Save",
  async () => {
    const view = draw(BOT);
    const name = await view.findByLabelText("Name");
    const title = view.getByLabelText("Title");
    const form = name.closest("form") as HTMLElement;
    const save = within(form).getByRole("button", { name: "Save" });
    // Nothing changed yet, so nothing to save.
    expect(save.hasAttribute("disabled")).toBe(true);
    // Examples in the empty fields, so a person sees the kind of answer each takes.
    expect(title.getAttribute("placeholder")).toBe(
      "Research, marketing, admin",
    );
    expect(
      view.getByLabelText("What it does").getAttribute("placeholder"),
    ).toBe("What should this Bot help with?");

    const user = userEvent.setup({ document: name.ownerDocument, delay: null });
    await user.clear(name);
    await user.type(name, "Sales Desk");
    await user.clear(title);
    await user.type(title, "Sales");
    await act(async () => {
      fireEvent.click(save);
    });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ name: "Sales Desk", title: "Sales" });
    expect(await view.findByText("Saved.")).toBeTruthy();
  },
  TYPING,
);

/**
 * What the server offers can't be read here (its deployment answers 404, and the answer loaded before
 * each test is dropped), so a save can't know
 * whether it keeps the fields a change leaves out. It sends at once, never waiting out the read's
 * retry, with the body every server takes: the person's change over the four fields an older server
 * needs, as the Bot was last read. Nothing the person changed is dropped, and nothing is sent that
 * any server refuses.
 *
 * FOUND IN CI, 1 JAN 2027: with the deployment read shared by every answer, the save waited out the
 * shared read's retry, so its write went out a retry later (deploymentAnswerOnce).
 */
test(
  "Save pressed while what the server offers can't be read sends at once, the change over the Bot as last read",
  async () => {
    server.use(
      http.get(
        "*/api/v2/organizations/:organizationId/deployment",
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    queryClient.removeQueries({ queryKey: deploymentKeys.all });
    const view = draw(BOT);
    await save(view, null, "Name", "Sales Desk");

    expect(
      queryClient.getQueryData(deploymentCapabilitiesQueryOptions().queryKey),
    ).toBeUndefined();
    expect(patches).toHaveLength(1);
    expect(patches[0]).toEqual({
      name: "Sales Desk",
      title: BOT.title,
      roleDescription: BOT.roleDescription,
      visibility: BOT.visibility,
    });
  },
  TYPING,
);

test(
  "a field nobody typed in follows a change made elsewhere, so Save never sends the old value back",
  async () => {
    const view = draw(BOT);
    const name = await view.findByLabelText("Name");
    const title = view.getByLabelText("Title") as HTMLInputElement;

    // Someone renames the Bot's title in another tab while this page is open.
    stored = { ...stored, title: "Accounts payable" };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: agentKeys.all });
    });
    expect(await view.findByDisplayValue("Accounts payable")).toBe(title);

    const user = userEvent.setup({ document: name.ownerDocument, delay: null });
    await user.clear(name);
    await user.type(name, "Sales Desk");
    await act(async () => {
      fireEvent.click(
        within(name.closest("form") as HTMLElement).getByRole("button", {
          name: "Save",
        }),
      );
    });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({
      name: "Sales Desk",
      title: "Accounts payable",
    });
  },
  TYPING,
);
