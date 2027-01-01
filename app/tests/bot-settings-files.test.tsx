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
import { useState } from "react";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { BotSettingsFromAddress } from "@/components/bot-settings/from-address";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { EditBotDeterminedFileCard } from "@/components/settings-tools/edit-bot-determined-file-card";
import {
  getCreateBotSkillMockHandler,
  getDeleteBotSkillFileMockHandler,
  getDownloadBotSkillFileMockHandler,
  getGetBotDeterminedMockHandler,
  getGetBotDeterminedResponseMock,
  getReplaceBotInstructionsMockHandler,
  getReplaceBotSkillFileMockHandler,
} from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills.msw";
import {
  getGetBotMockHandler,
  getGetBotResponseMock,
} from "@/lib/api/generated/bots/bots.msw";
import type {
  BotDetermined,
  BotDeterminedSkill,
  BotSkillInput,
} from "@/lib/api/generated/model";
import { carryBotFile } from "@/lib/bot-determined/carried-file";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's files in the new design's Bot settings: INSTRUCTIONS.md and the skills its Bot admins wrote,
 * as a group under Setup's Instructions, each opening as a page of the side panel. Through the real
 * panel and the real reads and writes (lib/bot-determined), against the API as the spec gives it: the
 * MSW handlers generated beside the client, answering from one stateful server, as Bot Admin's own
 * tab's test does. Every control Bot Admin's Instructions & skills tab has is here, and who sees them
 * is Bot Admin's rule.
 *
 * What's pinned is what carries the state: a control's role and name, the panel's title, the request
 * sent. Never the words beside them.
 */

const BOT = "growth";
const SKILL = "contracts-redline-review";
const SKILL_TEXT = "---\nname: Redline review\n---\nCompare it to the MSA.\n";

let folder: BotDetermined;
let botAdmin = true;
let redesign = true;
/** Whether getBot says this person sets the Bot up (viewerAccess.canEdit). */
let canEdit = true;
const requests: string[] = [];
const sent: { at: string; body: unknown }[] = [];

function fresh() {
  folder = { ...getGetBotDeterminedResponseMock(), botId: BOT };
  botAdmin = true;
  redesign = true;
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
      partialBotChanges: true,
      redesign,
      botAdmin,
    }),
  ),
  getGetBotMockHandler(() => {
    const { bot } = getGetBotResponseMock();
    return {
      bot: {
        ...bot,
        id: BOT,
        name: "Growth Analyst",
        endpoint: null,
        systemOwned: false,
        canManage: canEdit,
        withheld: false,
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
      folder.skills = folder.skills.map((one) =>
        one.slug === was.slug ? copy : one,
      );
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
  getCreateBotSkillMockHandler(async ({ request }) => {
    const body = (await request.json()) as BotSkillInput;
    sent.push({ at: "create", body });
    const skill: BotDeterminedSkill = {
      slug: "pipeline-review",
      title: body.name,
      summary: "",
      ownBot: true,
      otherBots: 0,
      files: [
        { path: "SKILL.md", bytes: 10, mediaType: "text/markdown", text: true },
      ],
      editedBy: null,
      editedAt: null,
    };
    folder.skills = [...folder.skills, skill];
    return skill;
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
});

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://openbot.invalid/",
    width: 1440,
    height: 900,
  });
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

function Opener() {
  const panel = useSidePanel();
  const [addressed, setAddressed] = useState(false);
  return (
    <>
      <button
        onClick={() => openBotSettings(panel, { botId: BOT, chatId: "chat-1" })}
        type="button"
      >
        Open Bot settings
      </button>
      {/* As the Bot's chat does for `?botSettings=instructionsFile` (from-address.tsx). */}
      <button onClick={() => setAddressed(true)} type="button">
        Open the address
      </button>
      {addressed ? (
        <BotSettingsFromAddress
          at={{ botId: BOT, chatId: "chat-1" }}
          onOpened={() => {}}
          page="instructionsFile"
        />
      ) : null}
    </>
  );
}

function draw() {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Opener />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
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

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settleReactWork();
}

const panelTitled = (view: ReturnType<typeof render>, name: string) =>
  view.findByRole("complementary", { name }, { timeout: 5000 });

/** Bot settings, then Setup. */
async function openSetup(view: ReturnType<typeof render>) {
  await click(await view.findByRole("button", { name: "Open Bot settings" }));
  const panel = await panelTitled(view, "Bot settings");
  await within(panel).findByText("Growth Analyst");
  await click(within(panel).getByRole("button", { name: /^Setup/ }));
  return panelTitled(view, "Setup");
}

/** Setup's row named `name`, once the Bot's files are read. */
function fileRow(setup: HTMLElement, name: RegExp) {
  return waitFor(() => within(setup).getByRole("button", { name }));
}

test("Setup lists the Bot's files under Instructions; INSTRUCTIONS.md opens, edits in place and saves whole", async () => {
  const view = draw();
  const setup = await openSetup(view);
  await fileRow(setup, /^INSTRUCTIONS\.md/);
  const group = setup.querySelector("[data-bot-files]") as HTMLElement;
  const rows = [...group.querySelectorAll(".bot-settings-row b")].map(
    (b) => b.textContent,
  );
  expect(rows).toEqual([
    "INSTRUCTIONS.md",
    "Review a redline against our MSA",
    "New skill",
  ]);

  await click(within(group).getByRole("button", { name: /^INSTRUCTIONS\.md/ }));
  const page = await panelTitled(view, "INSTRUCTIONS.md");
  await click(await within(page).findByRole("button", { name: "Edit" }));
  const field = within(page).getByRole("textbox", {
    name: "Text of INSTRUCTIONS.md",
  });
  const save = within(page).getByRole("button", { name: "Save" });
  // Nothing changed yet: nothing to save.
  expect((save as HTMLButtonElement).disabled).toBe(true);
  const user = userEvent.setup({ document: field.ownerDocument, delay: null });
  await user.clear(field);
  await user.type(field, "Answer first.");
  await click(within(page).getByRole("button", { name: "Save" }));

  expect(sent).toEqual([
    { at: "instructions", body: { text: "Answer first." } },
  ]);
  expect(
    requests
      .filter((line) => line.startsWith("PUT"))
      .map((line) => line.split("?")[0]),
  ).toEqual([
    `PUT /api/v2/organizations/default/bots/${BOT}/determined/instructions`,
  ]);
  await waitFor(() => expect(within(page).queryByRole("textbox")).toBeNull());
  expect(folder.instructions.text).toBe("Answer first.");
});

test("a skill opens its files, SKILL.md first; a shared skill says it copies, saves a copy, and Back lands on the copy", async () => {
  folder.skills = folder.skills.map((skill) => ({ ...skill, otherBots: 2 }));
  const view = draw();
  const setup = await openSetup(view);
  await click(await fileRow(setup, /^Review a redline/));
  const skill = await panelTitled(view, "Review a redline against our MSA");
  const files = await waitFor(() => {
    const found = [...skill.querySelectorAll(".bot-settings-row b")].map(
      (b) => b.textContent,
    );
    if (found.length === 0) throw new Error("not read yet");
    return found;
  });
  expect(files).toEqual(["SKILL.md", "msa-2026.pdf"]);

  await click(within(skill).getByRole("button", { name: /^SKILL\.md/ }));
  const file = await panelTitled(view, "SKILL.md");
  // SKILL.md is never deleted.
  await within(file).findByRole("button", { name: "Edit" });
  expect(within(file).queryByRole("button", { name: /Delete/ })).toBeNull();
  expect(
    requests.some((line) =>
      line.endsWith(`/determined/skills/${SKILL}/file?path=SKILL.md`),
    ),
  ).toBe(true);

  expect(file.querySelector("[data-copy-notice]")).toBeNull();
  await click(within(file).getByRole("button", { name: "Edit" }));
  expect(file.querySelector("[data-copy-notice]")).not.toBeNull();
  const field = within(file).getByRole("textbox");
  const user = userEvent.setup({ document: field.ownerDocument, delay: null });
  await user.type(field, "Flag any uncapped indemnity.");
  await click(within(file).getByRole("button", { name: "Save a copy" }));
  expect(sent.map((one) => one.at)).toEqual([`skill ${SKILL}`]);
  // The page stays on the file, now the copy's, read rendered.
  await waitFor(() => expect(within(file).queryByRole("textbox")).toBeNull());
  expect(file.querySelector('[data-determined-file="text"]')).not.toBeNull();

  await click(within(file).getByRole("button", { name: "Back" }));
  const back = await panelTitled(view, "Review a redline against our MSA");
  await within(back).findByRole("heading", { name: `skills/${SKILL}-2` });
});

test("a PDF reference file reads as bytes with Download and Delete file; Delete asks first, then removes it", async () => {
  const view = draw();
  const setup = await openSetup(view);
  await click(await fileRow(setup, /^Review a redline/));
  const skill = await panelTitled(view, "Review a redline against our MSA");
  await click(
    await within(skill).findByRole("button", { name: /^msa-2026\.pdf/ }),
  );
  const file = await panelTitled(view, "msa-2026.pdf");
  await within(file).findByRole("button", { name: "Download" });
  expect(file.querySelector('[data-determined-file="pdf"]')).not.toBeNull();
  // Not text: nothing to edit.
  expect(within(file).queryByRole("button", { name: "Edit" })).toBeNull();

  await click(within(file).getByRole("button", { name: "Delete file" }));
  const question = within(file).getByRole("group", {
    name: "Delete msa-2026.pdf",
  });
  expect(sent).toEqual([]);
  await click(within(question).getByRole("button", { name: "Delete file" }));
  expect(sent).toEqual([{ at: `delete ${SKILL}`, body: "msa-2026.pdf" }]);
  // Back on the skill, which no longer lists it.
  const after = await panelTitled(view, "Review a redline against our MSA");
  await waitFor(() =>
    expect(
      within(after).queryByRole("button", { name: /^msa-2026\.pdf/ }),
    ).toBeNull(),
  );
});

test("a link to one file (today's ?file=) opens that file's page on INSTRUCTIONS.md's address, and Back walks up", async () => {
  // What Bot Admin's tab's address leaves for Bot settings when it sends a link on (its beforeLoad).
  carryBotFile(BOT, `determined/skills/${SKILL}/msa-2026.pdf`);
  const view = draw();
  await click(await view.findByRole("button", { name: "Open the address" }));
  const file = await panelTitled(view, "msa-2026.pdf");
  await within(file).findByRole("button", { name: "Download" });
  await click(within(file).getByRole("button", { name: "Back" }));
  const skill = await panelTitled(view, "Review a redline against our MSA");
  await click(within(skill).getByRole("button", { name: "Back" }));
  const instructions = await panelTitled(view, "INSTRUCTIONS.md");
  await within(instructions).findByRole("button", { name: "Edit" });
  await click(within(instructions).getByRole("button", { name: "Back" }));
  await panelTitled(view, "Setup");
  // Taken once: the address opened again lands on INSTRUCTIONS.md alone.
  cleanup();
  queryClient.clear();
  const again = draw();
  await click(await again.findByRole("button", { name: "Open the address" }));
  const page = await panelTitled(again, "INSTRUCTIONS.md");
  await within(page).findByRole("button", { name: "Edit" });
  await settleReactWork();
  expect(
    again.queryByRole("complementary", { name: "msa-2026.pdf" }),
  ).toBeNull();
});

test("New skill sends its SKILL.md from the form, then Setup lists it", async () => {
  const view = draw();
  const setup = await openSetup(view);
  await click(await fileRow(setup, /^New skill/));
  const page = await panelTitled(view, "New skill");
  const add = within(page).getByRole("button", { name: "Add skill" });
  expect((add as HTMLButtonElement).disabled).toBe(true);
  const name = within(page).getByRole("textbox", { name: "Name" });
  const user = userEvent.setup({ document: name.ownerDocument, delay: null });
  await user.type(name, "Pipeline review");
  await user.type(
    within(page).getByRole("textbox", { name: "Instructions" }),
    "Sum the pipeline by stage.",
  );
  await click(within(page).getByRole("button", { name: "Add skill" }));

  expect(sent).toHaveLength(1);
  expect(sent[0]).toEqual({
    at: "create",
    body: {
      name: "Pipeline review",
      files: [
        {
          path: "SKILL.md",
          text: "---\nname: Pipeline review\n---\nSum the pipeline by stage.\n",
        },
      ],
    },
  });
  const back = await panelTitled(view, "Setup");
  await fileRow(back, /^Pipeline review/);
});

test("somebody who only uses the Bot, or anybody where Bot Admin isn't offered, sees no files in Setup", async () => {
  for (const world of ["user", "no bot admin"] as const) {
    if (world === "user") canEdit = false;
    else botAdmin = false;
    const view = draw();
    const setup = await openSetup(view);
    await within(setup).findByRole("button", { name: /^Computer/ });
    await waitFor(() =>
      expect(requests.some((line) => line.endsWith(`/bots/${BOT}`))).toBe(true),
    );
    await settleReactWork();
    expect(setup.querySelector("[data-bot-files]")).toBeNull();
    expect(
      within(setup).queryByRole("button", { name: /^INSTRUCTIONS\.md/ }),
    ).toBeNull();
    cleanup();
    queryClient.clear();
    fresh();
  }
});

test("the file card links the Bot's files in Bot settings in the new design, and today's tab without it", async () => {
  const output = {
    action: "write",
    bot: { id: BOT, name: "Growth Analyst" },
    path: "INSTRUCTIONS.md",
    text: "Answer first.",
    screen: {
      label: "Instructions & skills",
      path: `/bots/${BOT}/instructions`,
    },
  };
  for (const [on, href] of [
    [true, `/bots/${BOT}?settings=instructionsFile`],
    [false, `/bots/${BOT}/instructions`],
  ] as const) {
    redesign = on;
    const root = createRootRoute({
      component: () => (
        <EditBotDeterminedFileCard
          args={{ action: "write", path: "INSTRUCTIONS.md" }}
          output={output}
          state="done"
          tool="edit_bot_determined_file"
        />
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
    await waitFor(() =>
      expect(view.getByRole("link").getAttribute("href")).toBe(href),
    );
    cleanup();
    queryClient.clear();
  }
});
