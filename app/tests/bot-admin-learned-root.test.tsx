import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { useLearnedRoot } from "@/components/bot-admin/learned-tree";
import {
  getEditBotLearnedSkillMockHandler,
  getForgetBotLearnedSkillMockHandler,
  getGetBotLearnedMockHandler,
  getGetBotLearnedSkillMockHandler,
} from "@/lib/api/generated/learning/learning.msw";
import type { BotLearned, BotLearnedSkill } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot admin's learned/ folder, through the client generated from the spec and only through it: the
 * server here answers at the spec's addresses, with the generated handlers, and keeps what it is told
 * the way the real one does (an edit replaces a file's text and says who edited it; a forget takes the
 * skill out of the list). Any other address answers 404 and is recorded.
 *
 * What it proves: outside Bot admin nothing is asked and nothing is drawn; inside it, global/ is the
 * Bot's own and per-user/ is only the caller's; a file opens with where it came from; Edit saves the
 * file and shows what was saved; Forget asks in place, then the skill leaves learned/.
 */

const ORG = "org-learned";
const BOT = "bot-dealdesk";

type Stored = BotLearnedSkill & {
  files: { path: string; text: string | null }[];
};

let botAdmin = true;
let globalReadable = true;
let skills: Stored[] = [];
const requests: string[] = [];
const edits: unknown[] = [];
const moves: { name: string; key: string | null }[] = [];
/** The names determined/ already has. */
const determined = new Set<string>();

function seed() {
  skills = [
    {
      name: "Score deal risk",
      description: "Use before a pipeline review.",
      scope: "global",
      files: [
        {
          path: "SKILL.md",
          text: "Use before a pipeline review.\n\nExplain the top 3 drivers for any deal above 60.",
        },
        {
          path: "score_deal_risk.ts",
          text: "export function scoreDealRisk(): number {\n  return 0;\n}",
        },
      ],
      source: {
        revision: "17",
        approvedAt: "2026-12-09T10:00:00.000Z",
        approvedBy: { id: "user_maya", name: "Maya Chen" },
        editedAt: null,
        editedBy: null,
      },
    },
    {
      name: "Preferences",
      description: "How Maya likes her answers.",
      scope: "personal",
      files: [{ path: "SKILL.md", text: "Wants risk scores as a table." }],
      source: {
        revision: "4",
        approvedAt: null,
        approvedBy: null,
        editedAt: null,
        editedBy: null,
      },
    },
  ];
}

const listed = (): BotLearned => {
  const summary = (skill: Stored) => ({
    name: skill.name,
    description: skill.description,
    scope: skill.scope,
    files: skill.files.map((file) => ({
      path: file.path,
      binary: file.text === null,
    })),
    source: skill.source,
  });
  return {
    globalReadable,
    global: globalReadable
      ? skills.filter((one) => one.scope === "global").map(summary)
      : [],
    personal: skills.filter((one) => one.scope === "personal").map(summary),
  };
};

const find = (scope: string, name: string) =>
  skills.find((one) => one.scope === scope && one.name === name);

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ botAdmin }),
  ),
  // Bot admin switched off while the page is open: every learned/ address refuses, as slice 0's
  // BotAdminRefused does, and the deployment says no from then on.
  http.all("*/api/v2/organizations/:organizationId/bots/:botId/learned*", () =>
    botAdmin
      ? undefined
      : HttpResponse.json(
          {
            type: "https://open.bot/errors/bot-admin-off",
            title: "Bot admin is off.",
            status: 403,
            detail: "Bot admin isn't offered in this organization.",
            code: "BOT_ADMIN_OFF",
          },
          {
            status: 403,
            headers: { "Content-Type": "application/problem+json" },
          },
        ),
  ),
  getGetBotLearnedMockHandler(() => listed()),
  getGetBotLearnedSkillMockHandler(({ params }) => {
    const skill = find(
      params.learnedScope,
      decodeURIComponent(params.skillName),
    );
    if (!skill) throw new Error(`no learned skill ${params.skillName}`);
    return skill;
  }),
  getEditBotLearnedSkillMockHandler(async ({ params, request }) => {
    const body = await request.json();
    edits.push({ params, body, key: request.headers.get("Idempotency-Key") });
    const skill = find(
      params.learnedScope,
      decodeURIComponent(params.skillName),
    );
    if (!skill) throw new Error(`no learned skill ${params.skillName}`);
    for (const file of body.files) {
      const kept = skill.files.find((one) => one.path === file.path);
      if (kept) kept.text = file.text;
    }
    skill.source = {
      ...skill.source,
      editedAt: "2026-12-16T10:00:00.000Z",
      editedBy: { id: "user_dev", name: "Dev Patel" },
    };
    return skill;
  }),
  getForgetBotLearnedSkillMockHandler(({ params }) => {
    skills = skills.filter(
      (one) =>
        !(
          one.scope === params.learnedScope &&
          one.name === decodeURIComponent(params.skillName)
        ),
    );
  }),
  // moveBotLearnedSkill as the spec has it: 204 and the skill leaves learned/, or 409 when determined/
  // already has that name, with the spec's own example problem.
  http.post(
    "*/api/v2/organizations/:organizationId/bots/:botId/learned/global/:skillName/move-to-determined",
    ({ params, request }) => {
      const name = decodeURIComponent(String(params.skillName));
      moves.push({ name, key: request.headers.get("Idempotency-Key") });
      if (determined.has(name))
        return HttpResponse.json(
          {
            type: "https://open.bot/errors/determined-skill-exists",
            title: "A skill by that name exists.",
            status: 409,
            detail: `This Bot already has a skill called ${name} in determined/. Rename one first.`,
            code: "DETERMINED_SKILL_EXISTS",
            category: "conflict",
            retryable: false,
          },
          {
            status: 409,
            headers: { "Content-Type": "application/problem+json" },
          },
        );
      skills = skills.filter(
        (one) => !(one.scope === "global" && one.name === name),
      );
      determined.add(name);
      return new HttpResponse(null, { status: 204 });
    },
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${decodeURIComponent(url.pathname)}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  requests.length = 0;
  edits.length = 0;
  moves.length = 0;
  determined.clear();
  botAdmin = true;
  globalReadable = true;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/**
 * The learned/ root as slice 5's tab uses it: a row per node, and the pane `renderFile` draws for the
 * file that is open.
 */
function Harness() {
  const root = useLearnedRoot(BOT);
  const [open, setOpen] = useState<string | null>(null);
  if (!root) return <p data-no-root>no learned root</p>;
  return (
    <div>
      <nav aria-label={root.name} data-count={root.count}>
        {root.nodes.map((node) => (
          <button
            data-kind={node.kind}
            data-path={node.path}
            key={node.path}
            onClick={() => setOpen(node.path)}
            type="button"
          >
            {node.path}
          </button>
        ))}
      </nav>
      <main>{open ? root.renderFile(open) : null}</main>
    </div>
  );
}

function draw() {
  setCurrentOrganization(ORG);
  seed();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "user_maya",
    email: "maya@northwind.example",
    name: "Maya Chen",
    role: "member",
    onboarding: null,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
}

const paths = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("nav [data-path]")].map(
    (row) => `${row.dataset.kind}:${row.dataset.path}`,
  );

test("outside Bot admin there is no learned/ root, and nothing about it is asked", async () => {
  botAdmin = false;
  const view = draw();
  await waitFor(() =>
    expect(requests).toContain(`GET /api/v2/organizations/${ORG}/deployment`),
  );
  await settleReactWork();
  expect(view.container.querySelector("[data-no-root]")).not.toBeNull();
  expect(requests.some((one) => one.includes("/learned"))).toBe(false);
});

test("when Bot admin is switched off while the page is open, a refused read asks again and learned/ goes", async () => {
  const view = draw();
  await view.findByRole("navigation", { name: "learned" });
  const asked = requests.filter((one) => one.endsWith("/deployment")).length;
  botAdmin = false;
  // The next read of learned/ (a focus, a refresh) is refused with BOT_ADMIN_OFF.
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ["bot-learned"] });
  });
  await view.findByText("no learned root");
  expect(
    requests.filter((one) => one.endsWith("/deployment")).length,
  ).toBeGreaterThan(asked);
});

test("learned/ lists the Bot's own skills under global/ and only the caller's own under per-user/", async () => {
  const view = draw();
  const nav = await view.findByRole("navigation", { name: "learned" });
  expect(nav.dataset.count).toBe("3");
  expect(paths(view.container)).toEqual([
    "folder:learned/global",
    "folder:learned/global/Score deal risk",
    "file:learned/global/Score deal risk/SKILL.md",
    "file:learned/global/Score deal risk/score_deal_risk.ts",
    "folder:learned/per-user",
    "folder:learned/per-user/maya-chen",
    "folder:learned/per-user/maya-chen/Preferences",
    "file:learned/per-user/maya-chen/Preferences/SKILL.md",
  ]);
  expect(requests).toContain(
    `GET /api/v2/organizations/${ORG}/bots/${BOT}/learned`,
  );
});

test("someone who may not change the Bot sees only their own, with no global/", async () => {
  globalReadable = false;
  const view = draw();
  await view.findByRole("navigation", { name: "learned" });
  expect(paths(view.container).some((one) => one.includes("global"))).toBe(
    false,
  );
  expect(paths(view.container)).toContain(
    "file:learned/per-user/maya-chen/Preferences/SKILL.md",
  );
});

test("a learned file opens with where it came from, and Edit saves it through the API and shows what was saved", async () => {
  const view = draw();
  await view.findByRole("navigation", { name: "learned" });
  fireEvent.click(
    view.container.querySelector(
      "[data-path='learned/global/Score deal risk/SKILL.md']",
    ) as HTMLElement,
  );
  const file = await view.findByRole("article");
  await within(file).findByText(/top 3 drivers for any deal above 60/);
  expect(file.dataset.learnedFile).toBe("global");
  expect(file.textContent).toContain("Maya Chen");

  fireEvent.click(within(file).getByRole("button", { name: "Edit" }));
  const box = within(file).getByRole("textbox", { name: "Text of SKILL.md" });
  const user = userEvent.setup({ document: box.ownerDocument, delay: null });
  await user.clear(box);
  await user.type(
    box,
    "Use before a pipeline review.{Enter}{Enter}Explain the top 3 drivers for any deal above 50.",
  );
  await act(async () => {
    fireEvent.click(within(file).getByRole("button", { name: "Save" }));
  });
  await within(file).findByText(/any deal above 50/);
  expect(within(file).queryByRole("textbox")).toBeNull();
  expect(edits).toHaveLength(1);
  expect(edits[0]).toMatchObject({
    params: { organizationId: ORG, botId: BOT, learnedScope: "global" },
    body: {
      files: [
        {
          path: "SKILL.md",
          text: "Use before a pipeline review.\n\nExplain the top 3 drivers for any deal above 50.",
        },
      ],
    },
  });
  expect((edits[0] as { key: string | null }).key).toBeTruthy();
  await within(file).findByText(/Dev Patel/);
});

test("Forget asks in place first, then the skill leaves learned/ and nothing else is touched", async () => {
  const view = draw();
  await view.findByRole("navigation", { name: "learned" });
  fireEvent.click(
    view.container.querySelector(
      "[data-path='learned/per-user/maya-chen/Preferences/SKILL.md']",
    ) as HTMLElement,
  );
  const file = await view.findByRole("article");
  await within(file).findByText(/risk scores as a table/);
  expect(file.dataset.learnedFile).toBe("personal");

  fireEvent.click(within(file).getByRole("button", { name: "Forget" }));
  // Nothing is sent until it is confirmed.
  expect(requests.some((one) => one.startsWith("DELETE"))).toBe(false);
  const ask = within(file).getByRole("group", { name: "Forget Preferences" });
  fireEvent.click(within(ask).getByRole("button", { name: "Forget skill" }));

  await waitFor(() =>
    expect(
      paths(view.container).some((one) => one.includes("Preferences")),
    ).toBe(false),
  );
  expect(requests).toContain(
    `DELETE /api/v2/organizations/${ORG}/bots/${BOT}/learned/personal/Preferences`,
  );
  expect(paths(view.container)).toContain(
    "file:learned/global/Score deal risk/SKILL.md",
  );
  expect(
    requests.filter(
      (one) => !one.includes("/learned") && !one.endsWith("/deployment"),
    ),
  ).toEqual([]);
});

async function openScoring(view: ReturnType<typeof draw>) {
  await view.findByRole("navigation", { name: "learned" });
  fireEvent.click(
    view.container.querySelector(
      "[data-path='learned/global/Score deal risk/SKILL.md']",
    ) as HTMLElement,
  );
  const file = await view.findByRole("article");
  await within(file).findByText(/top 3 drivers for any deal above 60/);
  return file;
}

test("Move to determined/ moves a global skill out of learned/ and reads determined/ again; a person's own can't move", async () => {
  const view = draw();
  // Something on the page reads determined/, as slice 5's tab does: a move must mark it stale.
  queryClient.setQueryData(["bot-determined", BOT, "list"], { skills: [] });
  const file = await openScoring(view);
  await act(async () => {
    fireEvent.click(
      within(file).getByRole("button", { name: "Move to determined/" }),
    );
  });
  await waitFor(() =>
    expect(paths(view.container).some((one) => one.includes("global/"))).toBe(
      false,
    ),
  );
  expect(moves).toHaveLength(1);
  expect(moves[0]?.name).toBe("Score deal risk");
  expect(moves[0]?.key).toBeTruthy();
  expect(
    queryClient.getQueryState(["bot-determined", BOT, "list"])?.isInvalidated,
  ).toBe(true);
  // A person's own learned skill has no Move: it stays theirs.
  fireEvent.click(
    view.container.querySelector(
      "[data-path='learned/per-user/maya-chen/Preferences/SKILL.md']",
    ) as HTMLElement,
  );
  const left = await view.findByRole("article");
  await within(left).findByText(/risk scores as a table/);
  expect(
    within(left).queryByRole("button", { name: "Move to determined/" }),
  ).toBeNull();
});

test("when determined/ already has that name, Move says so in the server's words and the skill stays", async () => {
  determined.add("Score deal risk");
  const view = draw();
  const file = await openScoring(view);
  await act(async () => {
    fireEvent.click(
      within(file).getByRole("button", { name: "Move to determined/" }),
    );
  });
  const said = await within(file).findByRole("alert");
  expect(said.textContent).toContain(
    "already has a skill called Score deal risk in determined/",
  );
  expect(paths(view.container)).toContain(
    "file:learned/global/Score deal risk/SKILL.md",
  );
  // The button is there to press again once the person renamed one.
  expect(
    within(file)
      .getByRole("button", { name: "Move to determined/" })
      .hasAttribute("disabled"),
  ).toBe(false);
});
