import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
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
import { BotAllowedModels } from "@/components/bot-admin/allowed-models";
import { BotAdminOnly } from "@/components/bot-admin/bot-admin-only";
import { InstructionsSkillsTab } from "@/components/bot-admin/instructions-skills/tab";
import { BotTabs } from "@/components/bot-profile/bot-tabs";
import {
  getDeleteBotSkillFileMockHandler,
  getDownloadBotSkillFileMockHandler,
  getGetBotDeterminedMockHandler,
  getGetBotDeterminedResponseMock,
  getGetBotModelsMockHandler,
  getReplaceBotInstructionsMockHandler,
  getReplaceBotModelsMockHandler,
  getReplaceBotSkillFileMockHandler,
} from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills.msw";
import type {
  BotDetermined,
  BotDeterminedSkill,
  BotModels,
} from "@/lib/api/generated/model";
import {
  getGetBotMockHandler,
  getGetBotResponseMock,
} from "@/lib/api/generated/bots/bots.msw";
import { getGetModelCatalogueMockHandler } from "@/lib/api/generated/models/models.msw";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Instructions & skills and its Allowed models (Bot Admin), against the API as the spec gives
 * it: the MSW handlers Orval generates beside the client, at the API's own addresses, answering from
 * one stateful server. A save changes what the next read returns, and a skill other Bots share comes
 * back under a new slug, as the server copies it.
 *
 * What's pinned is what carries the state: a row's aria-current and aria-expanded, a control's role
 * and name, the request sent, the address. Never the words beside them.
 */

const BOT = "deal-desk";
const SKILL = "contracts-redline-review";
const INSTRUCTIONS = "determined/INSTRUCTIONS.md";
const SKILL_MD = `determined/skills/${SKILL}/SKILL.md`;
const PDF = `determined/skills/${SKILL}/msa-2026.pdf`;
const SKILL_TEXT = "---\nname: Redline review\n---\nCompare it to the MSA.\n";

let folder: BotDetermined;
let models: BotModels;
let botAdmin: boolean | undefined = true;
/** What getBot says this person may do with the Bot (slice 0's viewerAccess). */
let canEdit = true;
const requests: string[] = [];
const sent: { at: string; body: unknown }[] = [];

function fresh() {
  folder = getGetBotDeterminedResponseMock();
  models = {
    botId: BOT,
    defaultModel: "openai/gpt-6.1-terra",
    allowed: "all",
    models: [],
    chosenHere: true,
  };
  botAdmin = true;
  canEdit = true;
}
fresh();

function skillOf(slug: string): BotDeterminedSkill {
  const skill = folder.skills.find((one) => one.slug === slug);
  if (!skill) throw new Error(`no skill ${slug}`);
  return skill;
}

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({
      edition: "team",
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      ...(botAdmin === undefined ? {} : { botAdmin }),
    }),
  ),
  getGetBotMockHandler(() => {
    const { bot } = getGetBotResponseMock();
    return {
      bot: {
        ...bot,
        id: BOT,
        canManage: canEdit,
        viewerAccess: {
          role: canEdit ? "bot_admin" : "user",
          canEdit,
          canDelete: canEdit,
          canShare: canEdit,
          canManageAccess: canEdit,
          canTransferOwnership: false,
          canSeeAudit: canEdit,
        },
      },
    };
  }),
  getGetBotDeterminedMockHandler(() => structuredClone(folder)),
  getReplaceBotInstructionsMockHandler(async ({ request }) => {
    const body = (await request.json()) as { text: string };
    sent.push({ at: "instructions", body });
    folder.instructions = { ...folder.instructions, text: body.text };
    return folder.instructions;
  }),
  getDownloadBotSkillFileMockHandler(({ request }) => {
    const path = new URL(request.url).searchParams.get("path");
    return new Blob([path === "SKILL.md" ? SKILL_TEXT : "%PDF-1.4\n%%EOF\n"]);
  }),
  getReplaceBotSkillFileMockHandler(async ({ request, params }) => {
    const body = (await request.json()) as { text: string };
    sent.push({ at: `skill ${params.skillId}`, body });
    const was = skillOf(params.skillId);
    // Shared with other Bots: the server gives this Bot its own copy, under a slug of its own.
    if (was.otherBots > 0) {
      const copy = { ...was, slug: `${was.slug}-2`, otherBots: 0 };
      folder.skills = [...folder.skills, copy];
      return copy;
    }
    return was;
  }),
  getDeleteBotSkillFileMockHandler(({ request, params }) => {
    const path = new URL(request.url).searchParams.get("path");
    sent.push({ at: `delete ${params.skillId}`, body: path });
    const skill = skillOf(params.skillId);
    skill.files = skill.files.filter((file) => file.path !== path);
    return skill;
  }),
  getGetBotModelsMockHandler(() => structuredClone(models)),
  getReplaceBotModelsMockHandler(async ({ request }) => {
    const body = (await request.json()) as {
      allowed: "all" | "some";
      models?: string[];
    };
    sent.push({ at: "models", body });
    models = { ...models, allowed: body.allowed, models: body.models ?? [] };
    return models;
  }),
  getGetModelCatalogueMockHandler(),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  // Slice 0's gate is the organization's: it asks only once one is in use.
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  queryClient.clear();
  requests.length = 0;
  sent.length = 0;
  fresh();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The tab at its own address, behind the gate, and the Bot's page it falls back to. */
function draw(path: string) {
  const rootRoute = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/bots/$agentId",
        component: () => (
          <div data-testid="bot-page">
            <BotTabs agentId={BOT} tab="overview" />
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/bots/$agentId/instructions",
        validateSearch: (search: Record<string, unknown>) =>
          typeof search.file === "string" ? { file: search.file } : {},
        component: () => (
          <BotAdminOnly agentId={BOT}>
            <InstructionsSkillsTab botId={BOT} />
          </BotAdminOnly>
        ),
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** A row of the tree by its path. */
function row(view: ReturnType<typeof render>, path: string) {
  const found = view.container.querySelector(
    `[data-tree-path="${path}"]`,
  ) as HTMLElement | null;
  if (!found) throw new Error(`no row ${path}`);
  return found;
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settleReactWork();
}

test("the tab draws determined/ as a tree: INSTRUCTIONS.md open first, a skill's folder with SKILL.md before its files", async () => {
  const { view, router } = draw(`/bots/${BOT}/instructions`);
  const tree = await view.findByRole("navigation");
  await waitFor(() => row(view, INSTRUCTIONS));

  const paths = [...tree.querySelectorAll("[data-tree-path]")].map((one) =>
    one.getAttribute("data-tree-path"),
  );
  expect(paths).toEqual([
    "determined",
    INSTRUCTIONS,
    "determined/skills",
    `determined/skills/${SKILL}`,
    SKILL_MD,
    PDF,
  ]);
  expect(row(view, INSTRUCTIONS).getAttribute("aria-current")).toBe("page");
  expect(
    view.container.querySelector('[data-determined-file="instructions"]'),
  ).not.toBeNull();

  // A file opens beside the tree, and its path is in the address.
  await click(row(view, SKILL_MD));
  expect(router.state.location.search).toEqual({ file: SKILL_MD });
  expect(row(view, SKILL_MD).getAttribute("aria-current")).toBe("page");
  expect(row(view, INSTRUCTIONS).getAttribute("aria-current")).toBeNull();
  expect(requests).toContain(
    `GET /api/v2/organizations/default/bots/${BOT}/determined/skills/${SKILL}/file?path=SKILL.md`,
  );

  // A folder closes by its path, and the files in it go with it.
  const folderRow = row(view, `determined/skills/${SKILL}`);
  expect(folderRow.getAttribute("aria-expanded")).toBe("true");
  await click(folderRow);
  expect(folderRow.getAttribute("aria-expanded")).toBe("false");
  expect(view.container.querySelector(`[data-tree-path="${PDF}"]`)).toBeNull();
});

test("editing INSTRUCTIONS.md sends the whole text and the tab reads it back", async () => {
  const { view } = draw(`/bots/${BOT}/instructions?file=${INSTRUCTIONS}`);
  const file = (await waitFor(() => {
    const found = view.container.querySelector(
      '[data-determined-file="instructions"]',
    );
    if (!found) throw new Error("not open yet");
    return found;
  })) as HTMLElement;
  await click(within(file).getByRole("button", { name: "Edit" }));
  const field = within(file).getByRole("textbox");
  const user = userEvent.setup({ document: field.ownerDocument, delay: null });
  await user.clear(field);
  await user.type(field, "Answer first.");
  const reads = requests.filter((line) => line.endsWith("/determined")).length;
  await click(within(file).getByRole("button", { name: "Save" }));

  expect(sent).toEqual([
    { at: "instructions", body: { text: "Answer first." } },
  ]);
  expect(
    requests
      .filter((line) => line.startsWith("PUT"))
      .map((l) => l.split("?")[0]),
  ).toEqual([
    `PUT /api/v2/organizations/default/bots/${BOT}/determined/instructions`,
  ]);
  // Read again after the save, so another tab's change can't hide behind this one.
  await waitFor(() =>
    expect(
      requests.filter((line) => line.endsWith("/determined")).length,
    ).toBeGreaterThan(reads),
  );
  expect(within(file).queryByRole("textbox")).toBeNull();
  expect(folder.instructions.text).toBe("Answer first.");
});

test("a skill other Bots share says it copies before saving, and the copy opens at its new path", async () => {
  folder.skills = folder.skills.map((skill) => ({ ...skill, otherBots: 2 }));
  const { view, router } = draw(`/bots/${BOT}/instructions?file=${SKILL_MD}`);
  const file = (await waitFor(() => {
    const found = view.container.querySelector('[data-determined-file="text"]');
    if (
      !found ||
      !within(found as HTMLElement).queryByRole("button", { name: "Edit" })
    )
      throw new Error("not loaded yet");
    return found;
  })) as HTMLElement;
  expect(file.querySelector("[data-copy-notice]")).toBeNull();

  await click(within(file).getByRole("button", { name: "Edit" }));
  expect(file.querySelector("[data-copy-notice]")).not.toBeNull();
  const field = within(file).getByRole("textbox");
  const user = userEvent.setup({ document: field.ownerDocument, delay: null });
  await user.type(field, "Flag any uncapped indemnity.");
  await click(within(file).getByRole("button", { name: "Save a copy" }));

  expect(sent.map((one) => one.at)).toEqual([`skill ${SKILL}`]);
  await waitFor(() =>
    expect(router.state.location.search).toEqual({
      file: `determined/skills/${SKILL}-2/SKILL.md`,
    }),
  );
  await waitFor(() =>
    expect(
      row(view, `determined/skills/${SKILL}-2/SKILL.md`).getAttribute(
        "aria-current",
      ),
    ).toBe("page"),
  );
});

test("a PDF reference file is read as bytes and opens with Download and Delete; SKILL.md has no Delete", async () => {
  const { view } = draw(`/bots/${BOT}/instructions?file=${PDF}`);
  const file = (await waitFor(() => {
    const found = view.container.querySelector('[data-determined-file="pdf"]');
    if (
      !found ||
      !within(found as HTMLElement).queryByRole("button", { name: /Download/ })
    )
      throw new Error("not loaded yet");
    return found;
  })) as HTMLElement;
  expect(requests).toContain(
    `GET /api/v2/organizations/default/bots/${BOT}/determined/skills/${SKILL}/file?path=msa-2026.pdf`,
  );

  await click(within(file).getByRole("button", { name: "Delete" }));
  const confirm = within(file).getByRole("group", {
    name: "Delete msa-2026.pdf",
  });
  await click(within(confirm).getByRole("button", { name: "Delete file" }));
  expect(sent).toEqual([{ at: `delete ${SKILL}`, body: "msa-2026.pdf" }]);
  await waitFor(() =>
    expect(
      view.container.querySelector(`[data-tree-path="${PDF}"]`),
    ).toBeNull(),
  );

  await click(row(view, SKILL_MD));
  const skill = (await waitFor(() => {
    const found = view.container.querySelector('[data-determined-file="text"]');
    if (!found) throw new Error("not open yet");
    return found;
  })) as HTMLElement;
  expect(within(skill).queryByRole("button", { name: "Delete" })).toBeNull();
});

test("a User of the Bot reads its instructions and skills with nothing to change: no Edit, Delete or New skill", async () => {
  canEdit = false;
  const { view } = draw(`/bots/${BOT}/instructions?file=${PDF}`);
  const file = (await waitFor(() => {
    const found = view.container.querySelector('[data-determined-file="pdf"]');
    if (
      !found ||
      !within(found as HTMLElement).queryByRole("button", { name: /Download/ })
    )
      throw new Error("not loaded yet");
    return found;
  })) as HTMLElement;
  await waitFor(() =>
    expect(requests.some((line) => line.endsWith(`/bots/${BOT}`))).toBe(true),
  );
  await settleReactWork();
  expect(within(file).queryByRole("button", { name: "Delete" })).toBeNull();
  expect(
    view.queryByRole("button", { name: /New skill in determined/ }),
  ).toBeNull();

  for (const path of [SKILL_MD, INSTRUCTIONS]) {
    await click(row(view, path));
    await settleReactWork();
    expect(view.queryByRole("button", { name: "Edit" })).toBeNull();
  }
  expect(sent).toEqual([]);
});

test("Bot Admin turned off while the tab is open: the refusal reads the gate again and the tab gives way to the Bot", async () => {
  const { view, router } = draw(`/bots/${BOT}/instructions`);
  await waitFor(() => row(view, INSTRUCTIONS));
  // The organization is taken off Bot Admin: the next read is refused, and getDeployment says no.
  botAdmin = false;
  server.use(
    http.get(
      "*/api/v2/organizations/:organizationId/bots/:botId/determined",
      () =>
        new HttpResponse(
          JSON.stringify({
            type: "about:blank",
            title: "Forbidden",
            status: 403,
            code: "BOT_ADMIN_OFF",
            detail: "Bot Admin isn't offered here.",
          }),
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    ),
  );
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ["bot-determined", BOT] });
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/bots/${BOT}`),
  );
  await view.findByTestId("bot-page");
});

test("Allowed models saves only the models ticked, with the default always among them", async () => {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotAllowedModels botId={BOT} />
    </QueryClientProvider>,
  );
  const some = await view.findByRole("radio", { name: /Only specific/ });
  await click(some);
  const pick = (name: string) =>
    view.container.querySelector(
      `[data-model="${name}"] [role="checkbox"]`,
    ) as HTMLElement;
  await waitFor(() => expect(pick("openai/gpt-6.2-sol")).not.toBeNull());
  // The default is ticked and can't be unticked.
  const fallback = pick("openai/gpt-6.1-terra");
  expect(fallback.getAttribute("aria-checked")).toBe("true");
  expect(fallback.hasAttribute("data-disabled")).toBe(true);

  await click(pick("openai/gpt-6.2-sol"));
  await click(view.getByRole("button", { name: "Save" }));
  expect(sent).toEqual([
    {
      at: "models",
      body: {
        allowed: "some",
        models: ["openai/gpt-6.1-terra", "openai/gpt-6.2-sol"],
      },
    },
  ]);
  expect(requests).toContain(
    `PUT /api/v2/organizations/default/bots/${BOT}/models`,
  );
});

test("a Bot that brings its own model shows the list as not applying, with nothing to change", async () => {
  models = { ...models, chosenHere: false };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotAllowedModels botId={BOT} />
    </QueryClientProvider>,
  );
  const some = await view.findByRole("radio", { name: /Only specific/ });
  expect(some.hasAttribute("data-disabled")).toBe(true);
  expect(view.queryByRole("button", { name: "Save" })).toBeNull();
});

for (const offered of [undefined, false] as const)
  test(`with botAdmin ${offered === undefined ? "absent" : "false"}, the Bot's page has no Instructions & skills tab and its address leads to the Bot`, async () => {
    botAdmin = offered;
    const { view, router } = draw(`/bots/${BOT}/instructions`);
    await view.findByTestId("bot-page");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/bots/${BOT}`),
    );
    await settleReactWork();
    const tabs = view
      .getAllByRole("tab")
      .map((tab) => tab.getAttribute("href"));
    expect(tabs).toEqual([
      `/bots/${BOT}`,
      `/bots/${BOT}/proactivity`,
      `/bots/${BOT}/settings`,
    ]);
    expect(requests.filter((line) => line.includes("/determined"))).toEqual([]);
  });

test("with botAdmin on, the Bot's page gains the Instructions & skills tab", async () => {
  const { view } = draw(`/bots/${BOT}`);
  await waitFor(() =>
    expect(
      view.getAllByRole("tab").map((tab) => tab.getAttribute("href")),
    ).toContain(`/bots/${BOT}/instructions`),
  );
});
