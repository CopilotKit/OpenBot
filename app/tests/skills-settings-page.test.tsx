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
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { authKeys } from "@/lib/auth/queries";
import { browserKeys } from "@/lib/browser/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { learningKeys } from "@/lib/learning/queries";
import { type Skill, skillKeys } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { Route as CapabilitiesRoute } from "@/routes/_authed/_app/capabilities.index";
import { Route as CapabilitiesMemoryRoute } from "@/routes/_authed/_app/capabilities.memory";
import { Route as CapabilitiesSkillsRoute } from "@/routes/_authed/_app/capabilities.skills";
import { Route as LearningRoute } from "@/routes/_authed/settings/learning";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

/** What the server answers a request the test cares about; undefined for a 404. */
type Serve = (
  url: string,
  init: RequestInit,
) => Response | undefined | Promise<Response | undefined>;

/**
 * Skills: the one page for "what does it know how to do?". The skills you wrote and the
 * ones your Bots learned are one list, each marked with how it was made.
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

const skill = (
  slug: string,
  title: string,
  ownerUserId: string | null,
): Skill => ({
  id: slug,
  slug,
  ownerUserId,
  title,
  summary: `${title}, step by step.`,
  instructions: "Do it.",
  grantedTo: [],
  tools: [],
  usableOnYourBots: ownerUserId !== null,
});

const refundOrder = {
  name: "refund-order",
  description: "Refunds an order.",
  open: false,
  approvedBy: null,
  sharing: "none",
};

function draw(
  edition: "team" | "personal",
  {
    browser = false,
    learning = true,
    written = true,
    learned = [refundOrder] as unknown[],
    skills = undefined as Skill[] | undefined,
    serve = undefined as Serve | undefined,
  } = {},
) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    (await serve?.(String(input), init ?? {})) ??
    Response.json({}, { status: 404 })) as unknown as typeof fetch;
  /*
   * A write the page makes refreshes the app's one query client (`@/query-client`), so a test that
   * writes draws the page on that one, emptied first.
   */
  const client = serve
    ? queryClient
    : new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
  if (serve) {
    client.clear();
    client.setDefaultOptions({
      queries: { retry: false, staleTime: Infinity },
    });
  }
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
  // The organization has Learning: the server said so (`learning` on the deployment).
  client.setQueryData(learningKeys.offered, true);
  if (written) {
    client.setQueryData(
      skillKeys.list(),
      skills ?? [
        skill("weekly-report", "Weekly report", "me"),
        skill("onboarding", "Onboarding", null),
      ],
    );
  }
  if (learning) {
    client.setQueryData(learningKeys.personal, {
      mode: "closed",
      sharingAllowed: true,
      skills: learned,
    });
  }
  client.setQueryData(learningKeys.review, {
    canReview: true,
    autoApprove: null,
    approved: 0,
    spaces: [
      {
        containerId: "me",
        kind: "recordings",
        label: "From your recordings",
        latestRun: null,
        proposals: [],
      },
    ],
  });
  client.setQueryData(browserKeys.state, { available: browser });
  const root = createRootRoute();
  const page = createRoute({
    path: "/skills",
    getParentRoute: () => root,
    component: () => <SkillsSettingsPage creating={false} />,
  });
  const one = createRoute({
    path: "/skills/$slug",
    getParentRoute: () => root,
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, one]),
    history: createMemoryHistory({ initialEntries: ["/skills"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The card of rows under a section heading. */
function section(view: ReturnType<typeof draw>, heading: string) {
  const title = view.getByRole("heading", { name: heading });
  return title.closest("section") as HTMLElement;
}

test("your written and learned skills are one list, each marked with how it was made", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Plugins" });
  const yours = section(view, "Your skills");
  const written = within(yours).getByText("Weekly report");
  expect(written.textContent).toContain("Written");
  const learned = within(yours).getByText("Refund order");
  expect(learned.textContent).toContain("Learned");
  // The admin's skill is not yours: it is under Organization skills, unmarked and read-only.
  expect(within(yours).queryByText("Onboarding")).toBeNull();
  const workspace = section(view, "Organization skills");
  expect(within(workspace).getByText("Onboarding")).toBeTruthy();

  const user = userEvent.setup({ document });
  const search = view.getByRole("searchbox", { name: "Search skills" });
  await user.type(search, "refund");
  expect(within(yours).getByText("Refund order")).toBeTruthy();
  expect(within(yours).queryByText("Weekly report")).toBeNull();
  expect(view.queryByText("Onboarding")).toBeNull();
  await user.type(search, "{Backspace>6/}");
  expect(within(yours).getByText("Weekly report")).toBeTruthy();
});

/*
 * OB-DESIGN-6, found in dogfooding (19 Dec 2026): someone wanted one skill on one Bot and found
 * nothing on Skills saying where. Your skills now says it, over the skills that open; the wording is
 * what's under test here.
 */
for (const edition of ["team", "personal"] as const) {
  test(`in the ${edition} edition, Your skills says to open a skill to choose which Bots use it`, async () => {
    const view = draw(edition);
    await view.findByRole("heading", { name: "Plugins" });
    const yours = section(view, "Your skills");
    await waitFor(() =>
      expect(yours.textContent).toContain("choose which Bots use it."),
    );
  });
}

test("in the personal edition, the skills written for every Bot are yours too, and open their own page", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Plugins" });
  const yours = section(view, "Your skills");
  const everyBot = within(yours).getByText("Onboarding");
  expect(everyBot.textContent).toContain("Written");
  expect(everyBot.closest("a")?.getAttribute("href")).toBe(
    "/skills/onboarding",
  );
  expect(
    view.queryByRole("heading", { name: "Organization skills" }),
  ).toBeNull();
});

test("New skill opens the side panel, and Teach a Bot is a row where a browser can run", async () => {
  const view = draw("team", { browser: true });
  await view.findByRole("heading", { name: "Plugins" });
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Add skill" }));
  expect(
    view.getByRole("menuitem", { name: "New skill" }).getAttribute("href"),
  ).toBe("/skills?new=true");
  expect(
    view.getByRole("link", { name: /Record a task/ }).getAttribute("href"),
  ).toBe("/browser");
});

test("in the personal edition, New skill opens the form whose skill has a switch per Bot", async () => {
  const view = draw("personal");
  await view.findByRole("heading", { name: "Plugins" });
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Add skill" }));
  expect(
    view.getByRole("menuitem", { name: "New skill" }).getAttribute("href"),
  ).toBe("/skills/new");
});

test("when recording is unavailable, existing recordings can still be analyzed", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Plugins" });
  expect(view.queryByRole("link", { name: /Record a task/ })).toBeNull();
  expect(
    view.getByRole("button", { name: /^Learn from saved recordings/ }),
  ).toBeTruthy();
});

test("the skills you wrote and New skill stay when Learning can't be read", async () => {
  const view = draw("team", { learning: false });
  await view.findByRole("heading", { name: "Plugins" });
  await view.findByText(
    "Couldn't load your Learning settings. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Weekly report")).toBeTruthy();
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Add skill" }));
  expect(view.getByRole("menuitem", { name: "New skill" })).toBeTruthy();
  expect(view.queryByText(/No skills yet/)).toBeNull();
});

test("in the personal edition too, the skills you wrote and New skill stay when Learning can't be read", async () => {
  const view = draw("personal", { learning: false });
  await view.findByRole("heading", { name: "Plugins" });
  await view.findByText(
    "Couldn't load your Learning settings. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Weekly report")).toBeTruthy();
  expect(within(yours).getByText("Onboarding")).toBeTruthy();
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Add skill" }));
  expect(view.getByRole("menuitem", { name: "New skill" })).toBeTruthy();
  expect(view.queryByText(/No skills yet/)).toBeNull();
});

test("no empty state when the skills you wrote couldn't be read", async () => {
  const view = draw("team", { written: false });
  await view.findByText(
    "Couldn't load the skills you wrote. Try again in a moment.",
  );
  const yours = section(view, "Your skills");
  expect(within(yours).getByText("Refund order")).toBeTruthy();
  cleanup();

  const empty = draw("team", { written: false, learned: [] });
  await empty.findByText(
    "Couldn't load the skills you wrote. Try again in a moment.",
  );
  expect(empty.queryByText(/No skills yet/)).toBeNull();
});

function redirectOf(
  route: { options: { beforeLoad?: unknown } },
  input: unknown = {},
) {
  try {
    (route.options.beforeLoad as (input: unknown) => void)(input);
  } catch (thrown) {
    return (thrown as { options?: { to?: string; search?: unknown } }).options;
  }
  return undefined;
}

test("Capabilities and Learning open Skills and Memory", () => {
  expect(redirectOf(CapabilitiesRoute as never)?.to).toBe("/skills");
  expect(redirectOf(LearningRoute as never)?.to).toBe("/skills");
  expect(redirectOf(CapabilitiesMemoryRoute as never)?.to).toBe("/memory");
  // The side panel's state travels with the old address.
  expect(
    redirectOf(CapabilitiesSkillsRoute as never, {
      search: { edit: "weekly-report" },
    }),
  ).toMatchObject({
    to: "/skills",
    search: { edit: "weekly-report" },
  });
});

test("both lists come before the setting about who else's Bots use them", async () => {
  const view = draw("team", { browser: true });
  await view.findByRole("heading", { name: "Organization skills" });
  const headings = view
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
  expect(view.getByRole("link", { name: /Record a task/ })).toBeTruthy();
  expect(
    within(section(view, "Learning")).queryByRole("heading", {
      name: "Proposed skills",
    }),
  ).toBeNull();
  expect(
    within(section(view, "Learning")).getByRole("button", {
      name: /^Learn from (?!.*Learning in progress)/,
    }),
  ).toBeTruthy();
  expect(headings.slice(0, 3)).toEqual([
    "Your skills",
    "Learning",
    "Organization skills",
  ]);
  expect(headings.indexOf("Organization skills")).toBeLessThan(
    headings.indexOf("Who else's Bots use your skills"),
  );
});

test("a skill you wrote opens its own screen, and a workspace skill too", async () => {
  const view = draw("team");
  await view.findByRole("heading", { name: "Organization skills" });
  const yours = section(view, "Your skills");
  const written = within(yours).getByText("Weekly report").closest("a");
  expect(written?.getAttribute("href")).toBe("/skills/weekly-report");
  // Its menu sits beside the link, not inside it, and the row has no chevron: one outside the
  // link would open nothing.
  const row = written?.closest("[data-slot=item]");
  expect(
    written?.querySelector('[aria-label="More for Weekly report"]'),
  ).toBeNull();
  expect(
    row?.querySelector(
      '[data-slot=item-actions] [aria-label="More for Weekly report"]',
    ),
  ).toBeTruthy();
  expect(row?.querySelector("[data-slot=item-actions] > svg")).toBeNull();
  const workspace = section(view, "Organization skills");
  expect(
    within(workspace)
      .getByText("Onboarding")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/skills/onboarding");
});

/** What the upload operation was sent: its address, the type the bytes were sent as, and them. */
type Sent = {
  url: string;
  type: string | null;
  key: string | null;
  body: string;
};

/** The server's skill upload, answering `answer` and recording what it was sent. */
function uploads(answer: () => Response, list: () => Response) {
  const sent: Sent[] = [];
  const serve: Serve = async (url, init) => {
    if (url.endsWith(`${SKILLS_PATH.replace(/\/skills$/, "")}/skill-uploads`)) {
      const headers = new Headers(init.headers);
      sent.push({
        url,
        type: headers.get("content-type"),
        key: headers.get("idempotency-key"),
        body: await (init.body as Blob).text(),
      });
      return answer();
    }
    if (url.includes(SKILLS_PATH) && (init.method ?? "GET") === "GET")
      return list();
    return undefined;
  };
  return { sent, serve };
}

test("uploading a skill says what became of each one, and the list shows the new one marked Uploaded", async () => {
  const { sent, serve } = uploads(
    () =>
      Response.json({
        skills: [
          {
            name: "pdf-forms",
            slug: "pdf-forms",
            title: "PDF forms",
            outcome: "added",
          },
          {
            name: "weekly-report",
            slug: "weekly-report",
            title: "Weekly report",
            outcome: "unchanged",
          },
          {
            name: "Bad Name",
            slug: null,
            title: "Bad Name",
            outcome: "refused",
            reason:
              "A skill's name uses only lower-case letters, numbers and hyphens.",
          },
        ],
        notes: [
          {
            code: "files-left-out",
            message: "2 files were left out: .DS_Store and __MACOSX.",
            count: 2,
          },
        ],
      }),
    () =>
      skillsResponse([
        { slug: "weekly-report", title: "Weekly report", ownerUserId: "me" },
        {
          slug: "pdf-forms",
          title: "PDF forms",
          ownerUserId: "me",
          importedFrom: "skill-upload",
          files: [
            { path: "SKILL.md", bytes: 2048 },
            { path: "scripts/fill.py", bytes: 5120 },
          ],
        },
      ]),
  );
  const view = draw("team", { serve });
  await view.findByRole("heading", { name: "Plugins" });
  // Nothing is said until a file is picked.
  expect(view.container.querySelector("[data-slot=skill-upload]")).toBeNull();

  await userEvent
    .setup({ document })
    .upload(
      view.getByLabelText("Skill file"),
      new File(["PK zip bytes"], "pdf-forms.zip", { type: "" }),
    );

  const notice = (
    await view.findByText("Some skills in pdf-forms.zip weren't added")
  ).closest("[data-slot=skill-upload]") as HTMLElement;
  const lines = [...notice.querySelectorAll("li")].map((li) => li.textContent);
  expect(lines).toEqual([
    "PDF forms: added as /pdf-forms.",
    "Weekly report: no changes since your last upload.",
    "Bad Name: not added. A skill's name uses only lower-case letters, numbers and hyphens.",
    "2 files were left out: .DS_Store and __MACOSX.",
  ]);
  // A saved skill's name opens its page.
  expect(
    within(notice).getByText("PDF forms").closest("a")?.getAttribute("href"),
  ).toBe("/skills/pdf-forms");

  // The bytes as they were, sent as a zip whatever the browser called the file, once.
  expect(sent).toHaveLength(1);
  expect(sent[0]?.type).toBe("application/zip");
  expect(sent[0]?.body).toBe("PK zip bytes");
  expect(sent[0]?.key).toBeTruthy();

  // The list is read again, and the new skill is yours, marked as uploaded.
  const yours = section(view, "Your skills");
  const uploaded = await within(yours).findByText("PDF forms");
  expect(uploaded.textContent).toContain("Uploaded");
  expect(within(yours).getByText("Weekly report").textContent).toContain(
    "Written",
  );

  // Dismissed, it goes.
  await userEvent
    .setup({ document })
    .click(within(notice).getByRole("button", { name: "Dismiss" }));
  expect(view.container.querySelector("[data-slot=skill-upload]")).toBeNull();
});

test("an upload the server refuses says why in its words, and one over 30 MB is never sent", async () => {
  const { sent, serve } = uploads(
    () =>
      Response.json(
        {
          type: "about:blank",
          title: "Invalid skill upload",
          status: 400,
          code: "VALIDATION_ERROR",
          detail:
            "That file holds no skill. A skill is a folder with a SKILL.md in it.",
        },
        {
          status: 400,
          headers: { "content-type": "application/problem+json" },
        },
      ),
    () => skillsResponse([]),
  );
  const view = draw("personal", { serve });
  await view.findByRole("heading", { name: "Plugins" });

  await userEvent
    .setup({ document })
    .upload(
      view.getByLabelText("Skill file"),
      new File(["# Notes"], "notes.md", { type: "text/markdown" }),
    );
  const refused = (await view.findByText("Couldn't upload notes.md")).closest(
    "[data-slot=skill-upload]",
  ) as HTMLElement;
  expect(refused.textContent).toContain(
    "That file holds no skill. A skill is a folder with a SKILL.md in it.",
  );
  expect(sent[0]?.type).toBe("text/markdown");

  const large = new File(["x"], "huge.zip");
  Object.defineProperty(large, "size", { value: 31 * 1024 * 1024 });
  await userEvent
    .setup({ document })
    .upload(view.getByLabelText("Skill file"), large);
  await view.findByText("Couldn't upload huge.zip");
  expect(
    view.getByText("That file is over 30 MB. Upload a smaller one."),
  ).toBeTruthy();
  expect(sent).toHaveLength(1);
});
