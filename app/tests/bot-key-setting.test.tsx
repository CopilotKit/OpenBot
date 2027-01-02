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
import type { AgentProfile } from "@/lib/agents/queries";
import {
  getGetBotMockHandler,
  getRemoveBotKeyMockHandler,
  getUpdateBotMockHandler,
} from "@/lib/api/generated/bots/bots.msw";
import type { UpdateBotRequest } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import {
  botSetupRoutes,
  loadSetupDeployment,
  setupDeployment,
} from "./bot-setup-route";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot at an address of its own is given its key from its Setup page, under Connection, on a
 * screen of its own, and the key is never shown: the row says only whether one is set.
 *
 * Found dogfooding OpenBot Cloud: a person moved to Cloud, and their Bots connected over AG-UI to
 * their own agents failed every message, "refused the request (error 401)". The key hadn't come
 * across, and an existing Bot's Connection settings had only its Agent URL, so there was nowhere to
 * give it one again. New Bot had a Key field; an existing Bot had none.
 *
 * The server is the spec's own: the MSW handlers Orval generates beside the client, at the API's
 * addresses. A key the update is sent is kept, and the Bot read back says only that one is set
 * (`hasAuth`), as the server does; removeBotKey takes it away. So "A key is set" on the row is the
 * screen reading the server, not remembering what was typed.
 */

const SECRET = "Bearer sk-live-4f9a2b7c";
const NEWER = "Bearer sk-live-8d1e0f36";

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "research",
  name: "Research",
  title: "Research",
  roleDescription: "Finds things out.",
  avatarSeed: "research",
  visibility: "private",
  endpoint: "https://research-agent.up.railway.app/ag-ui",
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

/** The Bot as the server holds it, the key it keeps (never sent back), and what each write sent. */
let stored: AgentProfile = BOT;
let key: string | null = null;
let patches: UpdateBotRequest[] = [];
let removals: string[] = [];

const server = setupServer(
  // A server that accepts partial changes should receive the key alone.
  setupDeployment("partial"),
  getGetBotMockHandler(() => ({ bot: { ...stored, hasAuth: key !== null } })),
  getUpdateBotMockHandler(async ({ request }) => {
    const body = await request.json();
    patches.push(body);
    // A blank value sets no key; anything else replaces the one kept (api/openapi.yaml, BotKey).
    if (body.auth?.value?.trim()) key = body.auth.value;
    return { bot: { ...stored, hasAuth: key !== null } };
  }),
  getRemoveBotKeyMockHandler(({ params }) => {
    removals.push(String(params.botId));
    key = null;
    return { bot: { ...stored, hasAuth: false } };
  }),
  // Everything else the section asks for is not this test's business, and is not found.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(loadSetupDeployment);
afterEach(() => {
  cleanup();
  queryClient.clear();
  stored = BOT;
  key = null;
  patches = [];
  removals = [];
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

let router: ReturnType<typeof createRouter>;

/** A Bot's Setup, and the screens under it, at `at`, from the Bot the server returns. */
function draw(bot: AgentProfile, at = `/bots/${bot.id}/setup`) {
  stored = bot;
  const rootRoute = createRootRoute();
  router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: rootRoute.addChildren(botSetupRoutes(rootRoute)),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const SET = "A key is set. OpenBot sends it to the agent with every request.";
const NONE = "No key is set. OpenBot sends requests to the agent without one.";

async function keyRow(view: ReturnType<typeof draw>) {
  const heading = await view.findByRole("heading", { name: "Connection" });
  const section = heading.closest("section") ?? heading.parentElement;
  const row = section?.querySelector<HTMLElement>("[data-bot-key]");
  if (!row) throw new Error("no Key row under Connection");
  return row;
}

/** The Key screen's form, once it has drawn. */
async function keyForm(view: ReturnType<typeof draw>) {
  const field = (await view.findByLabelText("Key")) as HTMLInputElement;
  const form = field.closest("form");
  if (!form) throw new Error("no form around the Key field");
  return { field, form: within(form) };
}

/** A person typing into the Key field, then pressing Save. */
async function typeAndSave(view: ReturnType<typeof draw>, value: string) {
  const { field, form } = await keyForm(view);
  const user = userEvent.setup({ document: field.ownerDocument });
  await user.clear(field);
  if (value) await user.type(field, value);
  await act(async () => {
    fireEvent.click(form.getByRole("button", { name: "Save" }));
  });
  await settleReactWork();
}

/** Nothing on the page, inputs included, holds the key. */
function keyNowhere(view: ReturnType<typeof draw>, secret: string) {
  expect(view.baseElement.textContent ?? "").not.toContain(secret);
  for (const input of view.baseElement.querySelectorAll("input"))
    expect(input.value).not.toContain(secret);
}

test("whoever manages a Bot adds its key on a screen of its own, and Setup says a key is set without ever showing it", async () => {
  const view = draw(BOT);
  const row = await keyRow(view);
  expect(within(row).getByText("Key")).toBeTruthy();
  expect(within(row).getByText(NONE)).toBeTruthy();
  // A chevron row: a link to the key's own screen, not a dialog.
  expect(row.getAttribute("href")).toBe(`/bots/${BOT.id}/setup/key`);

  await act(async () => {
    fireEvent.click(row);
  });
  expect(await view.findByRole("heading", { name: "Add key" })).toBeTruthy();
  expect(view.queryByRole("dialog")).toBeNull();
  // The New Bot sheet's Key field: a password field, nothing filled in or remembered.
  const { field, form } = await keyForm(view);
  expect(field.type).toBe("password");
  expect(field.getAttribute("autocomplete")).toBe("off");
  expect(field.placeholder).toBe("Bearer …");
  expect(field.value).toBe("");
  expect(
    form.getByText(
      (_, node) => node?.getAttribute("data-slot") === "field-description",
    ).textContent,
  ).toBe(
    "Sent as an Authorization header with every request, and stored encrypted.",
  );
  // Nothing to remove until a key is set.
  expect(view.queryByRole("button", { name: "Remove" })).toBeNull();

  // Nothing typed is refused here: sent, it would leave the key as it is.
  await typeAndSave(view, "");
  expect(form.getByRole("alert").textContent).toBe(
    "Enter the key your agent expects.",
  );
  expect(patches).toEqual([]);

  await typeAndSave(view, SECRET);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/bots/${BOT.id}/setup`),
  );

  // One write, carrying the key as the Authorization header, and the address left as it is.
  expect(patches).toHaveLength(1);
  expect(patches[0]).toEqual({
    auth: { header: "Authorization", value: SECRET },
  });
  expect(patches[0]?.endpoint).toBeUndefined();
  // Back on Setup, which reads the server's answer.
  expect(await within(await keyRow(view)).findByText(SET)).toBeTruthy();
  keyNowhere(view, SECRET);
});

test("a key that is set is replaced from an empty field, and removed from the same screen", async () => {
  key = SECRET;
  const view = draw({ ...BOT, hasAuth: true }, `/bots/${BOT.id}/setup/key`);
  expect(
    await view.findByRole("heading", { name: "Replace key" }),
  ).toBeTruthy();
  // The key set now is never read back, so the field starts empty.
  expect((await keyForm(view)).field.value).toBe("");
  await typeAndSave(view, NEWER);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/bots/${BOT.id}/setup`),
  );
  expect(patches).toEqual([
    { auth: { header: "Authorization", value: NEWER } },
  ]);
  expect(key as string | null).toBe(NEWER);
  keyNowhere(view, NEWER);

  // Remove says beside its button what it does, then asks before it goes.
  await act(async () => {
    fireEvent.click(await keyRow(view));
  });
  const remove = await view.findByRole("button", { name: "Remove" });
  const removeRow = remove.closest("[data-slot=item]") as HTMLElement;
  expect(within(removeRow).getByText("Remove the key")).toBeTruthy();
  expect(
    within(removeRow).getByText(/OpenBot stops sending it to the agent/),
  ).toBeTruthy();
  await act(async () => {
    fireEvent.click(remove);
  });
  const asked = await view.findByRole("dialog");
  await settleReactWork();
  expect(removals).toEqual([]);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(asked).getByRole("button", { name: "Cancel" }),
    ),
  );
  await act(async () => {
    fireEvent.click(within(asked).getByRole("button", { name: "Remove" }));
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/bots/${BOT.id}/setup`),
  );
  expect(removals).toEqual(["research"]);
  expect(view.queryByRole("dialog")).toBeNull();
  // Back on Setup, read again: no key.
  expect(await within(await keyRow(view)).findByText(NONE)).toBeTruthy();
});

test("anyone who can't manage the Bot reads whether a key is set, and is linked nowhere", async () => {
  key = SECRET;
  const view = draw({ ...BOT, hasAuth: true, canManage: false, mine: false });
  const row = await keyRow(view);
  expect(within(row).getByText(SET)).toBeTruthy();
  expect(row.tagName).not.toBe("A");
  expect(within(row).queryAllByRole("button")).toEqual([]);
  cleanup();
  queryClient.clear();

  // Arriving at the key's screen anyway changes nothing.
  const direct = draw(
    { ...BOT, hasAuth: true, canManage: false, mine: false },
    `/bots/${BOT.id}/setup/key`,
  );
  expect(
    await direct.findByText(
      "Only whoever manages this Bot can change its key.",
    ),
  ).toBeTruthy();
  expect(direct.queryByLabelText("Key")).toBeNull();
});

test("a Bot that runs inside OpenBot has no Key row", async () => {
  const view = draw({ ...BOT, endpoint: null, builtIn: true });
  expect(await view.findByLabelText("Name")).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Connection" })).toBeNull();
});
