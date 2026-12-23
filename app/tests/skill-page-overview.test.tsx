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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";
import { SkillPage } from "@/components/manage/skill-page";
import { appKeys } from "@/lib/apps/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { type Skill, skillKeys } from "@/lib/skills/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * A skill's own screen, `/skills/$slug`: read first (who wrote it, its one-liner, the tools it
 * needs, its instructions as text), with Edit for the form on the same address.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const standup: Skill = {
  id: "standup",
  slug: "standup",
  ownerUserId: "me",
  title: "Standup",
  summary: "Write today's standup.",
  instructions: "Read my calendar.\n\nWrite three short lines.",
  grantedTo: [],
  tools: ["wiki/search_pages", "acme-crm/find_contact"],
  usableOnYourBots: true,
};

const workspace: Skill = {
  ...standup,
  id: "onboarding",
  slug: "onboarding",
  ownerUserId: null,
  title: "Onboarding",
  tools: [],
};

/** A skill uploaded as a zip of its folder: its files came with it, in the order the zip held them. */
/** The shipped skill, naming OpenBot's own Drive connector's tools. */
const findADocument: Skill = {
  ...standup,
  id: "find-a-document",
  slug: "find-a-document",
  ownerUserId: null,
  title: "Find a document",
  summary: "Search the connected document sources.",
  tools: ["google-drive/search_files", "google-drive/read_file_content"],
};

/**
 * Google Drive as Composio adds it: its own tool names, on a server id this deployment chose. The
 * shape the apps list gives it, from Composio's real action names.
 */
const composioDrive = {
  id: "srv_composio_googledrive",
  title: "Google Drive",
  tools: [
    {
      ref: "srv_composio_googledrive/GOOGLEDRIVE_FIND_FILE",
      name: "GOOGLEDRIVE_FIND_FILE",
      description: "Find files in Google Drive.",
      effect: "read",
    },
    {
      ref: "srv_composio_googledrive/GOOGLEDRIVE_DOWNLOAD_FILE",
      name: "GOOGLEDRIVE_DOWNLOAD_FILE",
      description: "Download a file from Google Drive.",
      effect: "read",
    },
    {
      ref: "srv_composio_googledrive/GOOGLEDRIVE_DELETE_FILE",
      name: "GOOGLEDRIVE_DELETE_FILE",
      description: "Delete a file.",
      effect: "write",
    },
  ],
};

const uploaded: Skill = {
  ...standup,
  id: "pdf-forms",
  slug: "pdf-forms",
  title: "PDF forms",
  summary: "Fill in a PDF form.",
  tools: [],
  importedFrom: "skill-upload",
  files: [
    { path: "scripts/fill_form.py", bytes: 5321 },
    { path: "SKILL.md", bytes: 812 },
    { path: "reference/fields.md", bytes: 2_400_000 },
  ],
};

/** The tools the last save sent, as the server would store them. */
let savedTools: string[] | undefined;

/** The server's refusal of a save, as it answers one: problem details with its own sentence. */
const REFUSED =
  "Couldn't find tools called google-drive/read_file_content, google-drive/search_files. Check their names, or refresh their apps and try again.";

function draw(
  path: string,
  {
    edition = "team" as "team" | "personal",
    refuseSave = false,
  }: { edition?: "team" | "personal"; refuseSave?: boolean } = {},
) {
  /** What the server answers: a save of the skill, and its list again after. */
  const sent: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    sent.push(`${method} ${url}`);
    if (method === "PUT" && typeof init?.body === "string")
      savedTools = (JSON.parse(init.body) as { tools?: string[] }).tools;
    if (method === "PUT" && refuseSave) {
      return new Response(
        JSON.stringify({
          type: "https://docs.open.bot/problems/validation-error",
          title: "Validation error",
          status: 400,
          code: "VALIDATION_ERROR",
          detail: REFUSED,
        }),
        {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (method === "PUT") {
      return Response.json({
        slug: "standup",
        title: "Standup",
        summary: "Write today's standup.",
        instructions: "Read my calendar.",
        tools: [],
        ownerId: "me",
        botIds: [],
        usableOnYourBots: true,
      });
    }
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "user",
  });
  client.setQueryData(skillKeys.list(), [
    standup,
    workspace,
    uploaded,
    findADocument,
  ]);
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
      ],
    },
    composioDrive,
  ]);
  const root = createRootRoute();
  const list = createRoute({
    path: "/skills",
    getParentRoute: () => root,
    component: () => null,
  });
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
  const history = createMemoryHistory({ initialEntries: ["/skills", path] });
  const router = createRouter({
    routeTree: root.addChildren([list, one]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, history, sent };
}

test("a skill opens read first: its name, who wrote it, its one-liner, tools and instructions", async () => {
  const { view } = draw("/skills/standup");
  expect(
    await view.findByRole("heading", { level: 1, name: "Standup" }),
  ).toBeTruthy();
  expect(view.getByText("Written by you · /standup")).toBeTruthy();
  expect(view.getByText("Write today's standup.")).toBeTruthy();
  expect(view.getByRole("heading", { name: "Tools it needs" })).toBeTruthy();
  // The instructions as text, not in a field.
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.getByText(/Read my calendar\./).textContent).toBe(
    "Read my calendar.\n\nWrite three short lines.",
  );
  expect(view.getByText("Skills").closest("a")?.getAttribute("href")).toBe(
    "/skills",
  );
  expect(view.getByText("Edit").closest("a")?.getAttribute("href")).toBe(
    "/skills/standup?edit=true",
  );
});

test("an uploaded skill lists its files, SKILL.md first, and says where its Bots find them", async () => {
  const { view } = draw("/skills/pdf-forms");
  await view.findByRole("heading", { level: 1, name: "PDF forms" });
  expect(view.getByText("Uploaded by you · /pdf-forms")).toBeTruthy();
  const files = view
    .getByRole("heading", { name: "Files" })
    .closest("section") as HTMLElement;
  expect(
    within(files).getByText(
      "Bots that use this skill find these files on their computer in skills/pdf-forms/.",
    ),
  ).toBeTruthy();
  const rows = [...files.querySelectorAll("[data-slot=item]")].map((row) => [
    row.querySelector("[data-slot=item-title]")?.textContent,
    row.querySelector("[data-slot=item-actions]")?.textContent,
  ]);
  expect(rows).toEqual([
    ["SKILL.md", "812 bytes"],
    ["scripts/fill_form.py", "5 KB"],
    ["reference/fields.md", "2.3 MB"],
  ]);
  // Its title, summary and instructions are edited as any skill's are.
  expect(view.getByText("Edit").closest("a")?.getAttribute("href")).toBe(
    "/skills/pdf-forms?edit=true",
  );
});

test("a skill written here has no Files section", async () => {
  const { view } = draw("/skills/standup");
  await view.findByRole("heading", { level: 1, name: "Standup" });
  expect(view.queryByRole("heading", { name: "Files" })).toBeNull();
});

test("tools are named by app, and an app not connected is named from the ref, never shown raw", async () => {
  const { view } = draw("/skills/standup");
  await view.findByRole("heading", { level: 1, name: "Standup" });
  expect(view.getByText("Acme wiki")).toBeTruthy();
  expect(view.getByText("Search pages")).toBeTruthy();
  expect(view.getByText("Connectors unavailable")).toBeTruthy();
  expect(view.getByText("Acme crm")).toBeTruthy();
  expect(view.getByText("Find contact")).toBeTruthy();
  expect(view.queryByText(/acme-crm\/find_contact/)).toBeNull();
});

/*
 * A shipped skill names OpenBot's own Drive connector's tools. With Google Drive through Composio,
 * those are the tools it loads, so they show under that app, never as an app not connected.
 */
test("a shipped skill's Drive tools show under a Composio Google Drive, not as an app not connected", async () => {
  const { view } = draw("/skills/find-a-document");
  await view.findByRole("heading", { level: 1, name: "Find a document" });
  expect(view.queryByText("Connectors unavailable")).toBeNull();
  expect(view.getByText("Google Drive")).toBeTruthy();
});

test("the picker ticks the Composio tools a shipped skill covers, and unticking one removes its declaration", async () => {
  const { view, sent } = draw("/skills/find-a-document?edit=true", {
    edition: "personal",
  });
  await view.findByRole("heading", { level: 1, name: "Edit skill" });
  // Nothing is shown as unavailable: both declared tools are offered here under Composio's names.
  expect(view.queryByText("Not available here")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: /Google Drive/ }));
  const dialog = await view.findByRole("dialog");
  const boxes = within(dialog).getAllByRole("checkbox");
  expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual([
    "true",
    "true",
    "false",
  ]);
  await userEvent.click(boxes[1] as HTMLElement);
  await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  await userEvent.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(sent.some((line) => line.startsWith("PUT "))).toBe(true),
  );
  expect(savedTools).toEqual(["google-drive/search_files"]);
});

test("a workspace skill is read-only in the team edition: an admin wrote it, so there is no Edit", async () => {
  const { view } = draw("/skills/onboarding");
  await view.findByRole("heading", { level: 1, name: "Onboarding" });
  expect(
    view.getByText("Written by an admin for everyone · /onboarding"),
  ).toBeTruthy();
  expect(view.getByText("None")).toBeTruthy();
  expect(view.queryByText("Edit")).toBeNull();
});

test("Edit opens the form on the same address, and Cancel goes back to the skill", async () => {
  const { view } = draw("/skills/standup?edit=true");
  expect(
    await view.findByRole("heading", { level: 1, name: "Edit skill" }),
  ).toBeTruthy();
  expect(view.getAllByRole("textbox").length).toBeGreaterThan(0);
  expect(view.getByText("Cancel").closest("a")?.getAttribute("href")).toBe(
    "/skills/standup",
  );
});

test("saving goes back to the skill and replaces the form, so Back doesn't open it again", async () => {
  const { view, router, history, sent } = draw("/skills/standup?edit=true");
  await view.findByRole("heading", { level: 1, name: "Edit skill" });
  const before = history.length;
  await userEvent.type(view.getByLabelText("Title"), " notes");
  await userEvent.click(view.getByText("Save changes"));
  await waitFor(() =>
    expect(router.state.location.href).toBe("/skills/standup"),
  );
  expect(sent.some((line) => line.startsWith("PUT "))).toBe(true);
  expect(history.length).toBe(before);
});

/*
 * A save the server refuses is said on the form, and is not also thrown into the page. It used to
 * escape as an unhandled rejection, which the app reports as a crash: production's "ClientError:
 * Couldn't find tools called google-drive/…" from the skill editor, on the web and on Desktop.
 */
test("a refused save is said on the form, the form stays, and nothing is thrown into the page", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { view, router } = draw("/skills/standup?edit=true", {
      refuseSave: true,
    });
    await view.findByRole("heading", { level: 1, name: "Edit skill" });
    // A save sends only what changed, so there is something to save.
    await userEvent.type(view.getByLabelText("Title"), " notes");
    await userEvent.click(view.getByRole("button", { name: "Save changes" }));
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(REFUSED);
    expect(router.state.location.href).toBe("/skills/standup?edit=true");
    expect(
      view
        .getByRole("button", { name: "Save changes" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await settleReactWork();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  expect(unhandled).toEqual([]);
});
