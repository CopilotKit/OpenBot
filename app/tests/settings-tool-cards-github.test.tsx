import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  approvalPhrase,
  readToolName,
  ruleTitle,
} from "@openbot/shared/tool-name";
import { lowerFirst } from "@openbot/shared/tool-name-words";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CALLS,
  type Call,
  type Scene,
  waitingRequests,
} from "./settings-tool-cards-github.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot getting code from GitHub and saving its commits back (`get_code_from_github`,
 * `save_code_to_github`), drawn in the conversation by their own cards: a save waiting on the person
 * with the whole plan (the overwrite called out when it replaces the branch's history), running, then
 * as what came of it, every branch, commit and pull request opening GitHub; and a checkout of a pull
 * request with the folder and branches it brought. The transcript draws the same thing live and from
 * history after a reload, so this is both.
 *
 * FOUND IN DOGFOODING (Sam, Desktop 1.2.14): asked to rebase and retarget a pull request, a Bot tried
 * to sign in to GitHub through the browser and then handed Sam a binary to push. Saving now goes
 * through the person's GitHub connection, and every save must show exactly what it does before the
 * person says yes: above all, when it overwrites commits on GitHub.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        requests: waitingRequests(),
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function messagesOf(calls: readonly Call[]): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    ...(call.result === undefined
      ? []
      : [
          {
            id: `${call.id}-result`,
            role: "tool" as const,
            toolCallId: call.id,
            content: call.result,
          },
        ]),
  ]);
}

function draw(scene: Scene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(CALLS.filter((call) => call.scene === scene))}
        restoring={false}
      />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const REPO = "https://github.com/northwind/freight-web";

const hrefOf = (scope: ReturnType<typeof within>, name: string | RegExp) =>
  scope.getByRole("link", { name }).getAttribute("href");

test("a save waits with its whole plan, and calls out the commits a replaced history takes off the branch", async () => {
  const view = draw("save");
  const regions = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(regions.length).toBe(2);
  const [rebase, fresh] = regions.map((region) => within(region));
  const [rebaseRegion, freshRegion] = regions;

  // The title says it replaces the branch's history; the overwrite leads the body, with what leaves.
  expect(
    rebase?.getByText(
      "Save code to dana/route-planner on GitHub, replacing its history",
    ),
  ).toBeTruthy();
  const warning = rebaseRegion?.querySelector(
    "[data-slot=alert][data-variant=destructive]",
  );
  expect(warning?.getAttribute("data-replaced-history")).toBe("2");
  expect(
    [...(warning?.querySelectorAll("li") ?? [])].map((li) => li.textContent),
  ).toEqual(["WIP route planner", "Fix planner after release branch merge"]);
  // It comes before everything else the save does.
  expect(
    rebaseRegion?.querySelector("[data-save-code=approval]")?.firstElementChild,
  ).toBe(warning ?? null);
  // Where it goes, each opening GitHub; the branch is there already, so it opens too.
  expect(hrefOf(rebase, "northwind/freight-web")).toBe(REPO);
  expect(hrefOf(rebase, "dana/route-planner")).toBe(
    `${REPO}/tree/dana/route-planner`,
  );
  // The commits it saves, by title only: a hash on the computer never appears on GitHub, where each
  // commit is written again, so the card shows none and links none.
  const commits = rebaseRegion?.querySelectorAll("[data-commit]") ?? [];
  expect([...commits].map((row) => row.textContent)).toEqual([
    "Plan routes nearest stop first",
    "Round drive time up and add loading time",
    "Test the route planner and say how routes are ordered",
  ]);
  expect(commits[0]?.querySelector("a")).toBeNull();
  // The pull request's target moves, said with both branches, linked to the pull request.
  expect(hrefOf(rebase, "#214 Plan routes nearest stop first")).toBe(
    `${REPO}/pull/214`,
  );
  expect(
    rebaseRegion?.querySelector("[data-pull-request-change]")?.textContent,
  ).toBe("Target changes from release/1.4 to main");
  // Every file, folded after six, with the fold's state on its button; then the diff card.
  const files = () =>
    [...(rebaseRegion?.querySelectorAll("[data-file]") ?? [])].map((row) =>
      row.getAttribute("data-file-status"),
    );
  expect(files().length).toBe(6);
  const more = rebase?.getByRole("button", { name: "Show 2 more files" });
  expect(more?.getAttribute("aria-expanded")).toBe("false");
  if (more) fireEvent.click(more);
  expect(files()).toEqual([
    "modified",
    "modified",
    "added",
    "modified",
    "added",
    "deleted",
    "renamed",
    "modified",
  ]);
  expect(
    rebase
      ?.getByRole("button", { name: "Show less" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  // The change itself, in the app's own diff card.
  expect(
    rebaseRegion
      ?.querySelector("[data-streamdown=code-block]")
      ?.getAttribute("aria-label"),
  ).toBe("Diff");
  // The approval preview cut the diff at 2,000 characters: the card says only the start shows.
  expect(rebaseRegion?.querySelector("[data-diff-cut]")).toBeTruthy();

  // A new branch: no link yet (it isn't on GitHub), marked New branch, and the pull request it opens.
  expect(
    fresh?.getByText("Save code to dana/fix-eta-rounding on GitHub"),
  ).toBeTruthy();
  expect(
    freshRegion?.querySelector("[data-slot=alert][data-variant=destructive]"),
  ).toBeNull();
  expect(
    fresh?.queryByRole("link", { name: "dana/fix-eta-rounding" }),
  ).toBeNull();
  expect(fresh?.getByText("New branch")).toBeTruthy();
  expect(
    freshRegion
      ?.querySelector("[data-pull-request]")
      ?.getAttribute("data-pull-request"),
  ).toBe("open");
  expect(freshRegion?.querySelector("[data-diff-cut]")).toBeNull();
});

test("a save once it ran draws what is on GitHub now, every branch, commit and pull request a link to it", async () => {
  const view = draw("save");
  await view.findAllByRole("link", {
    name: "#214 Plan routes nearest stop first",
  });
  const cards = [
    ...view.container.querySelectorAll<HTMLElement>("[data-slot=bot-card]"),
  ];
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "running",
    "done",
    "done",
    "refused",
  ]);
  const [running, rebased, fresh, refused] = cards.map((card) => within(card));
  expect(cards[0]?.getAttribute("aria-busy")).toBe("true");
  expect(running?.getByText("Saving to dana/route-planner")).toBeTruthy();

  // The rebase: the repository heads the card, the overwrite is said, and where the branch was links.
  expect(
    rebased
      ?.getByRole("link", { name: "northwind/freight-web on GitHub" })
      .getAttribute("href"),
  ).toBe(REPO);
  const warning = cards[1]?.querySelector(
    "[data-slot=alert][data-variant=destructive]",
  );
  expect(warning?.getAttribute("data-replaced-history")).toBe("2");
  expect(
    within(warning as HTMLElement)
      .getByRole("link", { name: /^Commit b6e0d4c/ })
      .getAttribute("href"),
  ).toBe(`${REPO}/commit/b6e0d4c2a8f1e3b5d7c9a0f2e4b6d8c0a1f3e5b7`);
  // Each saved commit by its title and short hash, both opening it on GitHub.
  expect(
    rebased
      ?.getByRole("link", { name: "Plan routes nearest stop first" })
      .getAttribute("href"),
  ).toBe(`${REPO}/commit/c81f2e94a07b5d3c6e1f8a2b9d0c4e7f6a5b3c21`);
  expect(hrefOf(rebased, "Commit 4a2d9c7 on GitHub")).toBe(
    `${REPO}/commit/4a2d9c7e1b0f8a6d3c5e2b9f7a1d0c8e6b4f2a13`,
  );
  expect(
    cards[1]
      ?.querySelector("[data-pull-request]")
      ?.getAttribute("data-pull-request"),
  ).toBe("retargeted");
  expect(
    cards[1]?.querySelector("[data-pull-request-change]")?.textContent,
  ).toBe("Target changed from release/1.4 to main");
  // The whole diff came with the result: nothing says it was cut.
  expect(cards[1]?.querySelector("[data-diff-cut]")).toBeNull();
  // Every link on the card opens GitHub, in the person's browser.
  for (const link of cards[1]?.querySelectorAll("a") ?? []) {
    expect(link.getAttribute("href")?.startsWith("https://github.com/")).toBe(
      true,
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  }

  // The new branch: marked new, linked now it exists, and the pull request it opened.
  expect(fresh?.getByText("New branch")).toBeTruthy();
  expect(hrefOf(fresh, "dana/fix-eta-rounding")).toBe(
    `${REPO}/tree/dana/fix-eta-rounding`,
  );
  expect(hrefOf(fresh, "#231 Don't count drive time for an empty route")).toBe(
    `${REPO}/pull/231`,
  );
  expect(fresh?.getByText("Opened")).toBeTruthy();
  expect(cards[2]?.querySelector("[data-slot=alert]")).toBeNull();

  // A refusal says why, in the server's words, and links nowhere.
  expect(
    refused?.getByText(
      "dana/route-planner moved on GitHub after you approved, so nothing was saved. Get the branch again and save on top of it.",
    ),
  ).toBeTruthy();
  expect(refused?.queryByRole("link")).toBeNull();
});

test("getting a pull request draws the folder, the branches and the pull request it brought", async () => {
  const view = draw("get");
  await view.findAllByRole("link", { name: "northwind/freight-web on GitHub" });
  const cards = [
    ...view.container.querySelectorAll<HTMLElement>("[data-slot=bot-card]"),
  ];
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "running",
    "done",
    "done",
    "failed",
  ]);
  const [running, pr, big, failed] = cards.map((card) => within(card));
  expect(running?.getByText("Getting pull request #214")).toBeTruthy();

  expect(
    cards[1]?.querySelector("[data-folder]")?.getAttribute("data-folder"),
  ).toBe("freight-web");
  expect(hrefOf(pr, "#214 Plan routes nearest stop first")).toBe(
    `${REPO}/pull/214`,
  );
  expect(
    pr?.getByText("2 commits, dana/route-planner into release/1.4"),
  ).toBeTruthy();
  expect(
    [...(cards[1]?.querySelectorAll("[data-branch]") ?? [])].map((row) =>
      row.getAttribute("data-branch"),
    ),
  ).toEqual(["dana/route-planner", "release/1.4", "main"]);
  expect(hrefOf(pr, "main")).toBe(`${REPO}/tree/main`);
  expect(cards[1]?.querySelector("[data-unverified]")).toBeNull();

  // GitHub's file list was cut short for a huge repository: a quiet note says not all was checked.
  expect(cards[2]?.querySelector("[data-unverified]")).toBeTruthy();
  expect(
    big
      ?.getByRole("link", { name: "northwind/monorepo on GitHub" })
      .getAttribute("href"),
  ).toBe("https://github.com/northwind/monorepo");

  expect(failed?.getByRole("alert")).toBeTruthy();
  expect(failed?.queryByRole("link")).toBeNull();
});

test("a save asks in a person's words, and says so when it replaces a branch's history", () => {
  const asks = (tool: string, args?: unknown, target?: unknown) =>
    approvalPhrase({
      toolRef: `openbot-settings/${tool}`,
      scope: "openbot-settings",
      ...(args === undefined ? {} : { args }),
      ...(target === undefined ? {} : { target }),
    });
  const [rebase, fresh] = CALLS.filter((call) => call.state === "waiting");
  expect(
    asks("save_code_to_github", rebase?.args, { change: rebase?.change }),
  ).toBe("save code to dana/route-planner on GitHub, replacing its history");
  expect(
    asks("save_code_to_github", fresh?.args, { change: fresh?.change }),
  ).toBe("save code to dana/fix-eta-rounding on GitHub");
  // Before a plan, asking to replace history is what says it.
  expect(
    asks("save_code_to_github", { branch: "fix/login", replaceHistory: true }),
  ).toBe("save code to fix/login on GitHub, replacing its history");
  expect(asks("save_code_to_github", { replaceHistory: true })).toBe(
    "save code to GitHub, replacing a branch's history",
  );
  expect(asks("save_code_to_github")).toBe("save code to GitHub");
  expect(
    ruleTitle({ toolRef: "openbot-settings/save_code_to_github", scope: "*" })
      .title,
  ).toBe("Save code to GitHub");
  // The step line names GitHub, while it runs and once it's done.
  expect(
    readToolName("mcp__openbot-settings__save_code_to_github", true),
  ).toEqual({
    label: "Saving code to GitHub",
  });
  expect(readToolName("mcp__openbot-settings__save_code_to_github")).toEqual({
    label: "Saved code to GitHub",
  });
  expect(
    readToolName("mcp__openbot-settings__get_code_from_github", true),
  ).toEqual({
    label: "Getting code from GitHub",
  });
  expect(readToolName("mcp__openbot-settings__get_code_from_github")).toEqual({
    label: "Got code from GitHub",
  });
  // Any other tool naming GitHub writes it as GitHub does, mid-sentence too.
  expect(readToolName("mcp__tracker__open_github_issue").label).toBe(
    "Open GitHub issue",
  );
  expect(
    approvalPhrase({ toolRef: "tracker/github_issues_sync", scope: "tracker" }),
  ).toBe("sync GitHub issues on Tracker");
  // A name with a capital inside keeps it at the start of a sentence's clause; a plain word doesn't.
  expect(lowerFirst("GitHub issues")).toBe("GitHub issues");
  expect(lowerFirst("GraphQL query")).toBe("GraphQL query");
  expect(lowerFirst("Get GitHub issues")).toBe("get GitHub issues");
});
