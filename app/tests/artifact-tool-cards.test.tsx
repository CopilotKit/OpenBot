import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ARTIFACT_TOOLS,
  readArtifactAnswer,
} from "@openbot/shared/artifacts/tools";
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
import { ChatTranscript } from "@/components/channels/chat-transcript";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { ArtifactTools } from "@/lib/copilot/artifact-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  artifactRecord,
  CASES,
  type Case,
  ME,
  PLAN,
  stored,
  turn,
} from "./artifact-tool-cards.data";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's artifact calls, drawn by the real transcript through the renderers the app registers, from
 * answers shaped as the server writes them (shared/artifacts/tools.ts). Every call is drawn as the
 * turn has it while it runs (`live`) and as a conversation opened again has it (`reloaded`), from the
 * same stored messages, so what a person saw in the turn is what they see when they come back.
 *
 * The server answers these tools for every Bot, built-in or connected over plain AG-UI, so nothing
 * here says which Bot called: the card is drawn from the answer alone.
 */

const originalFetch = globalThis.fetch;
const ARTIFACT_READ =
  /^\/api\/v2\/organizations\/[^/]+\/artifacts\/([^/]+)(?:\/versions\/(\d+))?$/;

/** The person's approvals, as the inbox answers them: a share waits on the person. */
let inbox: Record<string, unknown>[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // The artifact's own card may read the artifact and the version it is pinned to; a file card asks
  // whether its file is still there; a call OpenBot asks about is read from the inbox. Nothing else
  // here needs the server.
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost/",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: true,
        requests: inbox,
      });
      if (approvals) return approvals;
      const read = ARTIFACT_READ.exec(url.pathname);
      if (read?.[1] && read[2])
        return Response.json({
          version: {
            version: Number(read[2]),
            author: { kind: "person", personId: "person-dana", name: ME.name },
            note: null,
            createdAt: "2026-11-30T09:58:00.000Z",
            restoredFrom: null,
          },
          content: { markdown: "# Q4 launch plan\n\nShip onboarding v2." },
        });
      if (read?.[1])
        return Response.json({ artifact: artifactRecord(read[1]) });
      if (url.pathname.includes("/attachments/"))
        return new Response(null, { status: 200 });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  inbox = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function draw(messages: Message[], busy = false) {
  setCurrentOrganization("default");
  queryClient.setQueryData(currentUserQueryOptions().queryKey, {
    id: "person-dana",
    email: ME.email,
    name: ME.name,
    role: "member",
    onboarding: null,
  } as unknown as AuthenticatedUser);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ArtifactTools />
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { ...view, router };
}

/** Live (the turn still running) and reloaded (the conversation opened again), one after the other. */
async function bothWays(
  cases: Case[],
  check: (view: ReturnType<typeof draw>) => Promise<void>,
) {
  for (const busy of [true, false]) {
    const view = draw(turn(cases), busy);
    await check(view);
    cleanup();
    queryClient.clear();
  }
}

/** Every word a person reads in what the calls drew, with nothing hidden from a screen reader. */
function said(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[aria-hidden]")) hidden.remove();
  return copy.textContent ?? "";
}

test("every answer here is one the contract reads", () => {
  for (const call of Object.values(CASES) as Case[]) {
    if (call.answer === undefined) continue;
    expect({
      key: call.key,
      read: readArtifactAnswer(stored(call.answer)) !== null,
    }).toEqual({
      key: call.key,
      read: true,
    });
  }
});

test("a made, changed, restored or read artifact is its card, pinned to the version the answer names", async () => {
  // The card is the viewer's ArtifactCard: the kind and version on one line, what changed in full
  // on its own line under it.
  const pinned: [Case, string, string, string | null][] = [
    [CASES.create, "Q4 launch plan", "Document · v1", null],
    [CASES.edit, "Q4 launch plan", "Document · v3", "Tightened the summary"],
    [
      CASES.rewrite,
      "Q4 launch plan",
      "Document · v4",
      "Rewrote it for the board",
    ],
    [
      CASES.patch,
      "Board update, November",
      "Slides · v5",
      "Retitled the first slide",
    ],
    [CASES.restore, "Q4 launch plan", "Document · v6 · Restored v2", null],
    [CASES.read, "Q4 launch plan", "Document · v3", null],
  ];
  for (const [call, title, line, note] of pinned)
    await bothWays([call], async (view) => {
      const open = await view.findByRole("button", { name: `Open ${title}` });
      const frame = open.closest("[data-slot=artifact-card]") as HTMLElement;
      expect(frame).not.toBeNull();
      expect(within(frame).getByText(title)).toBeTruthy();
      expect(said(frame)).toContain(line);
      if (note)
        expect(
          frame.querySelector("[data-slot=artifact-card-note]")?.textContent,
        ).toBe(note);
      // Never the answer itself.
      expect(said(view.container)).not.toContain('"ok"');
    });
});

test("Open on the card opens the artifact beside the conversation, at the version the card shows", async () => {
  const view = draw(turn([CASES.edit]));
  fireEvent.click(
    await view.findByRole("button", { name: "Open Q4 launch plan" }),
  );
  await waitFor(() =>
    expect(view.router.state.location.search).toMatchObject({
      artifact: PLAN.id,
      artifactVersion: 3,
    }),
  );
});

test("an artifact's calls are never folded into the steps line, every one of them", async () => {
  // Two calls in a row would fold into "Used 2 tools" if the app drew no card for them.
  const view = draw(
    turn([CASES.read, CASES.edit, CASES.versions, CASES.share]),
  );
  await view.findByRole("region", { name: "Versions of Q4 launch plan" });
  expect(view.queryByText(/^Used \d+ tools$/)).toBeNull();
  // The read and the edit are of the same plan, so they are its one card (`oneCardPerArtifact`).
  expect(
    view.container.querySelectorAll("[data-slot=artifact-card]"),
  ).toHaveLength(1);
  expect(
    view.getByRole("region", { name: "Who can open Q4 launch plan" }),
  ).toBeTruthy();
  cleanup();

  // And every one of the eleven has a renderer of its own, so none is drawn as a generic step:
  // eleven calls a stopped turn left behind are eleven lines of their own, each saying what was tried.
  const all = draw(
    turn(
      ARTIFACT_TOOLS.map((tool, index) => ({
        key: `all-${index}`,
        tool,
        args: {},
        answer: undefined,
      })),
    ),
  );
  await all.findByText("Make an artifact, interrupted");
  expect(all.queryByText(/^Used \d+ tools$/)).toBeNull();
  for (const words of [
    "Make an artifact",
    "Edit an artifact",
    "Rewrite an artifact",
    "Update an artifact",
    "Rename an artifact",
    "Reading an artifact",
    "Looking through artifacts",
    "Checking an artifact's versions",
    "Restore a version",
    "Make a file",
    "Share an artifact",
    "Pin an artifact",
  ])
    expect(all.getByText(`${words}, interrupted`)).toBeTruthy();
});

test("a call still on its way shimmers, and one its turn left behind says it was interrupted", async () => {
  const running = draw(turn([CASES.running]), true);
  const line = await running.findByText("Making an artifact");
  expect(line.closest(".tool-line-running")).not.toBeNull();
  expect(running.getByText("Board update, November")).toBeTruthy();
  cleanup();

  const stopped = draw(turn([CASES.running]), false);
  expect(
    await stopped.findByText("Make an artifact, interrupted"),
  ).toBeTruthy();
  expect(stopped.container.querySelector(".tool-line-running")).toBeNull();
});

test("a search is the artifacts it found, each a way in, the first five and the rest a press away", async () => {
  await bothWays([CASES.list], async (view) => {
    const found = within(
      await view.findByRole("region", { name: "Artifacts found" }),
    );
    expect(found.getByText("7 artifacts match “q4”")).toBeTruthy();
    expect(found.getAllByRole("listitem")).toHaveLength(5);
    expect(found.getByText("Dashboard · v12")).toBeTruthy();
    fireEvent.click(found.getByRole("button", { name: "Show 2 more" }));
    expect(found.getAllByRole("listitem")).toHaveLength(7);
    expect(found.getByText("Page · v7")).toBeTruthy();
  });

  const view = draw(turn([CASES.list]));
  fireEvent.click(
    await view.findByRole("button", {
      name: "Open Board update, November, version 5",
    }),
  );
  await waitFor(() =>
    expect(view.router.state.location.search).toMatchObject({
      artifact: CASES.patch.answer.artifact.id,
    }),
  );
  cleanup();

  const none = draw(turn([CASES.listEmpty]));
  const empty = within(
    await none.findByRole("region", { name: "Artifacts found" }),
  );
  expect(empty.getByText("None match “budget”")).toBeTruthy();
  expect(empty.queryAllByRole("listitem")).toHaveLength(0);
});

test("a history says who made each version, what changed and which is current", async () => {
  await bothWays([CASES.versions], async (view) => {
    const history = await view.findByRole("region", {
      name: "Versions of Q4 launch plan",
    });
    const rows = within(history)
      .getAllByRole("listitem")
      .map((row) => said(row));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain("v6");
    expect(rows[0]).toContain("Researcher for you");
    expect(rows[0]).toContain("Current");
    expect(rows[0]).toContain("Restored from v2");
    expect(rows[1]).toContain("Scout, connected");
    expect(rows[1]).toContain("Added the risks section");
    expect(rows[2]).toContain("You");
    expect(rows[3]).toContain("Researcher for Sam Ortiz");
    expect(rows[4]).toContain("Sam Ortiz");
    expect(rows.filter((row) => row.includes("Current"))).toHaveLength(1);
    fireEvent.click(
      within(history).getByRole("button", { name: "Show 1 more version" }),
    );
    expect(within(history).getAllByRole("listitem")).toHaveLength(6);
  });

  const view = draw(turn([CASES.versions]));
  fireEvent.click(
    await view.findByRole("button", { name: /^Open version 4, by You/ }),
  );
  await waitFor(() =>
    expect(view.router.state.location.search).toMatchObject({
      artifact: PLAN.id,
      artifactVersion: 4,
    }),
  );
});

test("a share says who can open it now, in words", async () => {
  await bothWays([CASES.share], async (view) => {
    const card = within(
      await view.findByRole("region", { name: "Who can open Q4 launch plan" }),
    );
    expect(card.getAllByText("Anyone with the link").length).toBeGreaterThan(0);
    expect(
      card.getByRole("button", { name: "Copy the link to Q4 launch plan" }),
    );
    const people = card.getAllByRole("listitem").map((row) => said(row));
    expect(people).toEqual([
      "Sam OrtizEditor",
      "DesignTeamViewer",
      "alex@partner.exampleInvited by emailViewer",
    ]);
  });

  const organization = draw(turn([CASES.shareOrganization]));
  const card = within(
    await organization.findByRole("region", {
      name: "Who can open Q4 launch plan",
    }),
  );
  expect(card.getAllByText("Your organization").length).toBeGreaterThan(0);
  expect(
    card.getByText("Everyone in the organization can open it."),
  ).toBeTruthy();
  expect(card.queryByRole("button", { name: /Copy the link/ })).toBeNull();
});

/** OpenBot asking the person before a share, as the approval gate opens it for the call. */
function shareRequest(status: string, decision: string | null, call: string) {
  return {
    id: "approval-share",
    status,
    decision,
    decidedAt: decision ? "2026-11-30T10:01:00.000Z" : null,
    createdAt: "2026-11-30T10:00:00.000Z",
    action: {
      botId: "personal-assistant",
      toolRef: "openbot/artifact_share",
      effect: "write",
      scope: "openbot",
      threadId: "thread-1",
      toolCallId: call,
      args: CASES.share.args,
      target: { artifact: { title: PLAN.title } },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Sharing it with more people asks you first.",
        kind: "sending",
      },
    },
  };
}

test("a share waits on the person's answer as the approval card, then says who can open it", async () => {
  const call = `call-${CASES.share.key}-0`;
  inbox = [shareRequest("pending", null, call)];
  const waiting = draw(turn([{ ...CASES.share, answer: undefined }]), true);
  const card = await waiting.findByRole("region", {
    name: "Waiting for your approval",
  });
  // A link for anyone and a person added: asked as one change that names everybody it reaches, in
  // the approval card's own words.
  expect(
    within(card).getByText(
      "Share “Q4 launch plan” with anyone who has the link and share it with sam@example.com as an editor",
    ),
  ).toBeTruthy();
  expect(waiting.queryByRole("region", { name: /^Who can open/ })).toBeNull();
  cleanup();
  queryClient.clear();

  // Allowed, and the server answered: the answer's line, then who can open it now.
  inbox = [shareRequest("completed", "allow_once", call)];
  const shared = draw(turn([CASES.share]));
  expect(await shared.findByText("Allowed once:")).toBeTruthy();
  expect(
    await shared.findByRole("region", { name: "Who can open Q4 launch plan" }),
  ).toBeTruthy();
  expect(
    shared.queryByRole("region", { name: "Waiting for your approval" }),
  ).toBeNull();
});

test("a rename is the artifact under its new name, with the old one struck through beside it", async () => {
  await bothWays([CASES.rename], async (view) => {
    const card = await view.findByRole("region", {
      name: "Renamed Q4 launch plan to Q4 launch plan, final",
    });
    expect(card.getAttribute("data-slot")).toBe("artifact-rename");
    expect(
      card.querySelector("[data-slot=artifact-rename-from]")?.localName,
    ).toBe("del");
    expect(
      card.querySelector("[data-slot=artifact-rename-from]")?.textContent,
    ).toBe("Q4 launch plan");
    expect(
      card.querySelector("[data-slot=artifact-rename-to]")?.textContent,
    ).toBe("Q4 launch plan, final");
    // A screen reader hears it as a sentence; the kind and the version it was already at stay.
    expect(said(card)).toContain(
      "Renamed from Q4 launch plan to Q4 launch plan, final",
    );
    expect(said(card)).toContain("Document · v3 · Renamed");
    expect(said(view.container)).not.toContain('"ok"');
  });

  // Open opens the artifact beside the conversation.
  const view = draw(turn([CASES.rename]));
  fireEvent.click(
    await view.findByRole("button", { name: "Open Q4 launch plan, final" }),
  );
  await waitFor(() =>
    expect(view.router.state.location.search).toMatchObject({
      artifact: PLAN.id,
    }),
  );
});

test("a rename on its way names the new title, and one that didn't happen says so", async () => {
  const running = draw(turn([CASES.renameRunning]), true);
  const line = await running.findByText("Renaming an artifact");
  expect(line.closest(".tool-line-running")).not.toBeNull();
  expect(running.getByText("Q4 launch plan, final")).toBeTruthy();
  cleanup();

  await bothWays([CASES.renameForbidden], async (view) => {
    const notice = await view.findByText(
      "Didn't rename the artifact. It isn't allowed here.",
    );
    expect(
      notice.closest("[data-slot=artifact-notice]")?.getAttribute("data-tone"),
    ).toBe("blocked");
    expect(view.container.querySelector("[data-slot=artifact-rename]")).toBe(
      null,
    );
  });
  await bothWays([CASES.renameNotFound], async (view) => {
    expect(await view.findByText("Didn't rename the artifact")).toBeTruthy();
    expect(view.container.querySelector("[data-slot=artifact-rename]")).toBe(
      null,
    );
    expect(said(view.container)).not.toContain('"ok"');
  });
});

test("a pin is the artifact with the Artifacts page's filled pin, and an unpin its crossed-out one", async () => {
  await bothWays([CASES.pin], async (view) => {
    const card = await view.findByRole("region", {
      name: "Pinned Q4 launch plan",
    });
    expect(card.getAttribute("data-slot")).toBe("artifact-pin");
    expect(
      card.querySelector("[data-pinned]")?.getAttribute("data-pinned"),
    ).toBe("true");
    expect(said(card)).toContain("Document · v3");
    expect(said(card)).toContain("Pinned for you");
    expect(said(card)).toContain("It's under Pinned on the Artifacts page.");
    expect(said(view.container)).not.toContain('"ok"');
  });
  await bothWays([CASES.unpin], async (view) => {
    const card = await view.findByRole("region", {
      name: "Unpinned Board update, November",
    });
    expect(
      card.querySelector("[data-pinned]")?.getAttribute("data-pinned"),
    ).toBe("false");
    expect(said(card)).toContain("Slides · v5");
    expect(said(card)).toContain("Unpinned");
    expect(said(card)).not.toContain("Pinned for you");
  });

  // Open opens the artifact beside the conversation.
  const view = draw(turn([CASES.pin]));
  fireEvent.click(
    await view.findByRole("button", { name: "Open Q4 launch plan" }),
  );
  await waitFor(() =>
    expect(view.router.state.location.search).toMatchObject({
      artifact: PLAN.id,
    }),
  );
});

test("a pin on its way shimmers, and one that didn't happen says so", async () => {
  const running = draw(turn([CASES.pinRunning]), true);
  const line = await running.findByText("Pinning an artifact");
  expect(line.closest(".tool-line-running")).not.toBeNull();
  cleanup();

  await bothWays([CASES.pinForbidden], async (view) => {
    const notice = await view.findByText(
      "Didn't pin the artifact. It isn't allowed here.",
    );
    expect(
      notice.closest("[data-slot=artifact-notice]")?.getAttribute("data-tone"),
    ).toBe("blocked");
    expect(view.container.querySelector("[data-slot=artifact-pin]")).toBe(null);
  });
  await bothWays([CASES.pinNotFound], async (view) => {
    expect(await view.findByText("Didn't pin the artifact")).toBeTruthy();
    expect(view.container.querySelector("[data-slot=artifact-pin]")).toBe(null);
    expect(said(view.container)).not.toContain('"ok"');
  });
});

test("a page that built with warnings shows them in its card, each by its place, never as JSON", async () => {
  await bothWays([CASES.pageWarnings], async (view) => {
    const open = await view.findByRole("button", {
      name: "Open Q4 pricing calculator",
    });
    const card = open.closest("[data-slot=artifact-card]") as HTMLElement;
    const warnings = within(card).getByRole("region", {
      name: "Built with 4 warnings",
    });
    expect(said(warnings)).toContain("Built with 4 warnings");
    // The first three, each its place then what is wrong, without the place said twice.
    const items = () => [...warnings.querySelectorAll("li")];
    expect(items()).toHaveLength(3);
    expect(items()[0]?.querySelector("code")?.textContent).toBe(
      "src/App.tsx:14:5",
    );
    expect(items()[0]?.querySelector("p")?.textContent).toBe(
      'Duplicate key "monthly" in object literal',
    );
    // The rest a press away; a warning with no place is its message alone.
    fireEvent.click(
      within(warnings).getByRole("button", { name: /Show 1 more/ }),
    );
    expect(items()).toHaveLength(4);
    expect(items()[3]?.querySelector("code")).toBeNull();
    expect(items()[3]?.textContent).toBe(
      "The page names a package it never imports: date-fns",
    );
    expect(said(view.container)).not.toContain('"ok"');
    expect(said(view.container)).not.toContain('"message"');
  });

  // A write that built cleanly has no warnings section.
  const clean = draw(turn([CASES.edit]));
  await clean.findByRole("button", { name: "Open Q4 launch plan" });
  expect(
    clean.container.querySelector("[data-slot=artifact-build-warnings]"),
  ).toBeNull();
});

test("an export is the file, as every file a Bot sends is drawn, naming the artifact it came from", async () => {
  await bothWays([CASES.export], async (view) => {
    const file = await view.findByRole("figure", {
      name: "File from the Bot: Board update, November.pptx",
    });
    expect(
      within(file).getByText("PowerPoint presentation · 2.4 MB"),
    ).toBeTruthy();
    const from = view.getByRole("button", {
      name: "From “Board update, November”, v5",
    });
    expect(from).toBeTruthy();
  });
});

test("delete, duplicate, asking for access and turning a request down are each a card of their own, live and reloaded", async () => {
  // Deleted: what it was and what went with it, and nothing to open.
  await bothWays([CASES.deleted], async (view) => {
    const card = await view.findByRole("region", {
      name: "Deleted Board update, November",
    });
    expect(card.getAttribute("data-slot")).toBe("artifact-deleted");
    expect(said(card)).toContain("Slides · Deleted");
    expect(said(card)).toContain("Deleted for everyone");
    expect(within(card).queryByRole("button", { name: /^Open/ })).toBeNull();
    expect(said(view.container)).not.toContain('"ok"');
  });
  // Duplicated: the copy, a way into it, and what it came from.
  await bothWays([CASES.duplicate], async (view) => {
    const card = await view.findByRole("region", {
      name: "Copied Q4 launch plan to Q4 launch plan (copy)",
    });
    expect(card.getAttribute("data-slot")).toBe("artifact-duplicate");
    expect(said(card)).toContain("Document · v1 · Private copy");
    expect(said(card)).toContain("Copied from “Q4 launch plan”");
    expect(
      within(card).getByRole("button", { name: "Open Q4 launch plan (copy)" }),
    ).toBeTruthy();
  });
  // Asked for access: the role, the owner, never the answer.
  await bothWays([CASES.accessAsked], async (view) => {
    const card = await view.findByRole("region", {
      name: "Asked for access to Board update, November",
    });
    expect(said(card)).toContain("Owned by Priya Raman");
    expect(said(card)).toContain("Asked to be an editor");
  });
  // The requests, as the Share dialog lists them: who, and what they ask to be, in their words.
  await bothWays([CASES.requests], async (view) => {
    const card = await view.findByRole("region", {
      name: "Asking for access to Q4 launch plan",
    });
    expect(said(card)).toContain("2 asking for access");
    expect(said(card)).toContain(
      `Asks to be an editor: "I'm updating the pricing section for Thursday."`,
    );
    expect(said(card)).toContain("Asks to be a viewer.");
  });
  // Turned down: who, and that they aren't told.
  await bothWays([CASES.requestDeclined], async (view) => {
    const card = await view.findByRole("region", {
      name: "Turned down Sam Okafor's request for Q4 launch plan",
    });
    expect(said(card)).toContain("They aren't told.");
    expect(said(card)).toContain("Turned down");
  });
});

test("a delete nobody asked for, or one the person can't make, says so in one sentence", async () => {
  await bothWays([CASES.deleteUnattended], async (view) => {
    const notice = await view.findByText(
      "Didn't delete the artifact. That only happens when you ask for it in a conversation.",
    );
    expect(
      notice.closest("[data-slot=artifact-notice]")?.getAttribute("data-tone"),
    ).toBe("blocked");
    expect(view.container.querySelector("[data-slot=artifact-deleted]")).toBe(
      null,
    );
  });
  await bothWays([CASES.deleteForbidden], async (view) => {
    expect(
      await view.findByText(
        "Didn't delete the artifact. It isn't allowed here.",
      ),
    ).toBeTruthy();
    expect(said(view.container)).not.toContain("{");
  });
});

test("a refusal is one sentence a person understands, never the answer's JSON", async () => {
  const sentences: [Case, string, string][] = [
    [
      CASES.conflict,
      "reread",
      "“Q4 launch plan” changed since the Bot last read it, so the Bot is reading it again.",
    ],
    [
      CASES.editNotFound,
      "failed",
      "Didn't edit “Q4 launch plan”. The text it meant to change isn't there, so nothing changed.",
    ],
    [
      CASES.editTwice,
      "failed",
      "Didn't edit “Q4 launch plan”. The text it meant to change appears twice, so nothing changed.",
    ],
    [
      CASES.patchFailed,
      "failed",
      "Didn't update “Board update, November”. One of the changes couldn't be made, so nothing changed.",
    ],
    [
      CASES.shareDeclined,
      "declined",
      "Didn't share “Q4 launch plan”. You declined it.",
    ],
    [
      CASES.shareBlocked,
      "blocked",
      "Didn't share “Q4 launch plan”. It isn't allowed here.",
    ],
  ];
  for (const [call, tone, sentence] of sentences)
    await bothWays([call], async (view) => {
      const notice = await view.findByText(sentence);
      expect(
        notice
          .closest("[data-slot=artifact-notice]")
          ?.getAttribute("data-tone"),
      ).toBe(tone);
      expect(said(view.container)).not.toContain("{");
      expect(
        view.container.querySelector("[data-slot=artifact-card]"),
      ).toBeNull();
    });

  // A refusal the contract has no sentence for: the step didn't work, and the Bot's reason is folded.
  await bothWays([CASES.notFound], async (view) => {
    expect(await view.findByText("Read an artifact, didn't work")).toBeTruthy();
    expect(said(view.container)).not.toContain('"ok"');
  });
});

test("a built-in Bot's answer, stored encoded twice, draws exactly what a connected Bot's does", async () => {
  // A connected Bot's answer reaches the browser as the JSON; a built-in Bot's as a JSON string of it.
  const settled = async (view: ReturnType<typeof draw>) => {
    await waitFor(() =>
      expect(
        view.container.querySelector(
          "[data-slot^=artifact-], [data-slot=artifact-notice]",
        ),
      ).not.toBeNull(),
    );
    return said(view.container);
  };
  for (const call of [
    CASES.create,
    CASES.edit,
    CASES.restore,
    CASES.rename,
    CASES.pin,
    CASES.unpin,
    CASES.pageWarnings,
    CASES.read,
    CASES.list,
    CASES.versions,
    CASES.share,
    CASES.export,
    CASES.conflict,
    CASES.editTwice,
    CASES.shareDeclined,
  ] as Case[]) {
    const connected = await settled(draw(turn([call])));
    cleanup();
    queryClient.clear();
    const twice = JSON.stringify(stored(call.answer));
    expect(readArtifactAnswer(twice)).toEqual(
      readArtifactAnswer(stored(call.answer)),
    );
    const builtIn = await settled(draw(turn([{ ...call, answer: twice }])));
    cleanup();
    queryClient.clear();
    expect({ key: call.key, drawn: builtIn }).toEqual({
      key: call.key,
      drawn: connected,
    });
  }
});
