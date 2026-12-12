import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { z } from "zod";
import { SkillPage } from "@/components/manage/skill-page";
import type { Skill, SkillChange, SkillInput } from "@/lib/api/generated/model";
import {
  getGetDeploymentMockHandler,
  getGetDeploymentResponseMock,
} from "@/lib/api/generated/organization-settings/organization-settings.msw";
import {
  getListSkillsMockHandler,
  getReplaceSkillMockHandler,
  getUpdateSkillMockHandler,
} from "@/lib/api/generated/skills/skills.msw";
import { updateSkill } from "@/lib/api/generated/skills/skills";
import { organizationId } from "@/lib/api/request";
import { appKeys } from "@/lib/apps/queries";
import { authKeys } from "@/lib/auth/queries";
import { skillKeys } from "@/lib/skills/queries";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A change to a skill sends only what the person changed.
 *
 * Reported in dogfooding (the same lost update on a routine): a record open in two tabs, tab A changes
 * one field and saves, tab B changes another and saves, and tab A's change is gone. Edit skill sent
 * the whole form every time, its title, one-liner, instructions and tools, so a new title in a stale
 * tab wrote that tab's old instructions and tools back. Every major API's partial update sends and
 * keeps only the fields given (Google AIP-134, Microsoft Graph, GitHub, Notion, Jira, Stripe), and a
 * list's items one at a time where the screen ticks them one at a time (Jira's add and remove, GitHub's
 * labels), and so does Edit skill now, where the server says it takes one (`partialSkillChanges`).
 *
 * The server is the spec's own: the MSW handlers Orval generates beside the client. Its PATCH changes
 * only the fields it is sent, and adds and removes tools one at a time, as the real server does; its
 * PUT replaces the whole skill; its list answers with what it holds. Tab A is a second client's own
 * write, as a second tab sends it; tab B is the Edit skill page itself.
 */

const OPENED: Skill = {
  slug: "standup",
  title: "Standup",
  summary: "Write today's standup.",
  instructions: "Read my calendar.",
  tools: ["wiki/search_pages"],
  ownerId: "me",
  botIds: [],
  usableOnYourBots: true,
};

const TAB_A_SAYS = "Read my calendar and my open pull requests.";
const TAB_A_ADDS = "acme-crm/find_contact";

let stored: Skill = OPENED;
let patches: SkillChange[] = [];
let puts: SkillInput[] = [];
/** Whether the server says it serves updateSkill. */
let offers = true;

const sorted = (refs: Iterable<string>) => [...new Set(refs)].sort();

const server = setupServer(
  getGetDeploymentMockHandler(() => ({
    ...getGetDeploymentResponseMock(),
    edition: "team",
    partialSkillChanges: offers ? true : undefined,
  })),
  getListSkillsMockHandler(() => ({ skills: [stored], nextCursor: null })),
  getUpdateSkillMockHandler(async ({ request }) => {
    const body = await request.json();
    patches.push(body);
    // As the server does: a field the change leaves out keeps the value stored; tools one at a time.
    const removed = new Set(body.removeTools ?? []);
    stored = {
      ...stored,
      ...(body.title === undefined ? {} : { title: body.title.trim() }),
      ...(body.summary === undefined ? {} : { summary: body.summary }),
      ...(body.instructions === undefined
        ? {}
        : { instructions: body.instructions.trim() }),
      tools: sorted(
        [...stored.tools, ...(body.addTools ?? [])].filter(
          (ref) => !removed.has(ref),
        ),
      ),
    };
    return stored;
  }),
  getReplaceSkillMockHandler(async ({ request }) => {
    const body = await request.json();
    puts.push(body);
    // A rewrite: every field as sent.
    stored = {
      ...stored,
      title: body.title.trim(),
      summary: body.summary ?? "",
      instructions: body.instructions.trim(),
      tools: sorted(body.tools),
    };
    return stored;
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  stored = OPENED;
  patches = [];
  puts = [];
  offers = true;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** Tab B: Edit skill, opened now, reading the skill and what this OpenBot offers from the server. */
async function openTabB() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "user",
  });
  client.setQueryData(appKeys.list(), [
    {
      id: "wiki",
      title: "Acme wiki",
      tools: [
        {
          ref: "wiki/search_pages",
          name: "search_pages",
          description: "Search the wiki.",
          effect: "read",
        },
        {
          ref: "wiki/list_pages",
          name: "list_pages",
          description: "List the wiki's pages.",
          effect: "read",
        },
      ],
    },
  ]);
  const root = createRootRoute();
  const one = createRoute({
    path: "/skills/$slug",
    getParentRoute: () => root,
    validateSearch: z.object({ edit: z.boolean().optional() }),
    component: function One() {
      const { slug } = one.useParams();
      const { edit } = one.useSearch();
      return <SkillPage editing={edit === true} place="you" slug={slug} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([one]),
    history: createMemoryHistory({
      initialEntries: ["/skills/standup?edit=true"],
    }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("heading", { level: 1, name: "Edit skill" });
  await settleReactWork();
  return { view, router, client };
}

/** Tab A, a client of its own: new instructions and one tool more, saved. */
async function tabAChanges() {
  await updateSkill(
    organizationId(),
    OPENED.slug,
    { instructions: TAB_A_SAYS, addTools: [TAB_A_ADDS] },
    { "Idempotency-Key": crypto.randomUUID() },
  );
}

/** In tab B, a new title and one more of the wiki's tools ticked, then Save changes. */
async function tabBRetitlesAndTicks({
  view,
  router,
}: Awaited<ReturnType<typeof openTabB>>) {
  const user = userEvent.setup({ document, delay: null });
  const title = view.getByLabelText("Title") as HTMLInputElement;
  // Typed over the whole title, as a person selects it and types.
  await user.type(title, "Morning standup", {
    initialSelectionStart: 0,
    initialSelectionEnd: title.value.length,
  });
  await user.click(
    view.getByText("Acme wiki").closest("button") as HTMLElement,
  );
  const dialog = await view.findByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: "Use List pages" }),
  );
  await user.click(within(dialog).getByRole("button", { name: "Done" }));
  await user.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(router.state.location.href).toBe("/skills/standup"),
  );
  await settleReactWork();
}

test("a new title and a tool ticked in a tab opened before another tab's change keep that change", async () => {
  const tabB = await openTabB();
  await tabAChanges();
  expect(patches).toEqual([
    { instructions: TAB_A_SAYS, addTools: [TAB_A_ADDS] },
  ]);
  // Tab B has not read the skill again: it still shows the instructions it opened with.
  expect(
    (tabB.view.getByLabelText("Instructions") as HTMLTextAreaElement).value,
  ).toBe(OPENED.instructions);

  await tabBRetitlesAndTicks(tabB);

  // Tab B sent its title and its one tool alone, as a PATCH, and nothing as a whole rewrite.
  expect(puts).toEqual([]);
  expect(patches[1]).toEqual({
    title: "Morning standup",
    addTools: ["wiki/list_pages"],
  });
  // What tab A saved is still the skill's, beside what tab B saved.
  expect(stored).toMatchObject({
    title: "Morning standup",
    summary: OPENED.summary,
    instructions: TAB_A_SAYS,
    tools: sorted(["wiki/search_pages", TAB_A_ADDS, "wiki/list_pages"]),
  });
});

test("a tab that read the skill again after the other tab's change still sends only its own", async () => {
  const tabB = await openTabB();
  await tabAChanges();
  await act(async () => {
    await tabB.client.invalidateQueries({ queryKey: skillKeys.all });
  });
  await settleReactWork();

  await tabBRetitlesAndTicks(tabB);

  expect(patches[1]).toEqual({
    title: "Morning standup",
    addTools: ["wiki/list_pages"],
  });
  expect(stored.instructions).toBe(TAB_A_SAYS);
  expect(stored.tools).toContain(TAB_A_ADDS);
});

test("saving with nothing changed sends nothing and goes back to the skill", async () => {
  const { view, router } = await openTabB();
  const user = userEvent.setup({ document, delay: null });
  await user.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(router.state.location.href).toBe("/skills/standup"),
  );
  expect(patches).toEqual([]);
  expect(puts).toEqual([]);
});

/*
 * A server older than updateSkill answers 405 to it. There a save still sends the whole skill with
 * replaceSkill, as every save did before, so it keeps working against every server a released app
 * may meet.
 */
test("against a server without updateSkill, a save still writes the whole skill", async () => {
  offers = false;
  const tabB = await openTabB();

  await tabBRetitlesAndTicks(tabB);

  expect(patches).toEqual([]);
  expect(puts).toEqual([
    {
      title: "Morning standup",
      summary: OPENED.summary,
      instructions: OPENED.instructions,
      tools: ["wiki/search_pages", "wiki/list_pages"],
      forEveryone: false,
    },
  ]);
});
