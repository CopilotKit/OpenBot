import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SkillsSections } from "@/components/bot-profile/access";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { meResponse } from "./accounts-api";
import {
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

/**
 * A Bot's Skills page in the new design, on a server where a person's own skills reach the Bots they
 * own (`skillsReachEveryBot`). A skill of yours is on for this Bot unless it was switched off here,
 * granted or not: your own conversations with it offer it either way. Switching it off sends the
 * grant's delete, which the server keeps as a real off (`switchedOffOn`); on again, its put.
 *
 * Through the real queries and the real grant mutation, against a fetch that keeps the server's
 * state as the server does: the Bot's grants, and each skill's `botIds` and `switchedOffOn`.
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

const ORG = "/api/v2/organizations/default";

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "private",
  endpoint: null,
  builtIn: true,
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

/**
 * The server: `granted` the skills the Bot holds, `off` the ones switched off for it. A delete takes
 * the grant and switches it off; a put grants it and switches it back on, as the grant operations do.
 */
function serving(options: {
  redesign: boolean;
  granted?: string[];
  off?: string[];
  writes: string[];
}) {
  const granted = new Set(options.granted ?? []);
  const off = new Set(options.off ?? []);
  const all = [
    { slug: "recap", title: "Recap", owner: "me" },
    { slug: "plan", title: "Plan", owner: "me" },
  ];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url, "http://127.0.0.1").pathname;
    const method = init?.method ?? "GET";
    if (path === `${ORG}/deployment`)
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        redesign: options.redesign,
        skillsReachEveryBot: true,
      });
    if (path.startsWith(`${botGrantsPath(BOT.id)}/`) && method !== "GET") {
      const slug = all.find(({ slug }) =>
        decodeURIComponent(path).endsWith(slug),
      )?.slug;
      if (slug && method === "DELETE") {
        granted.delete(slug);
        off.add(slug);
      }
      if (slug && method === "PUT") {
        granted.add(slug);
        off.delete(slug);
      }
      options.writes.push(`${method} ${slug}`);
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            id: `skill:${slug}`,
            kind: "skill",
            ref: slug,
            action: null,
            skill: null,
          });
    }
    if (path.startsWith(botAppsPath(BOT.id))) return botAppsResponse([]);
    if (path.startsWith(botGrantsPath(BOT.id)))
      return botGrantsResponse({
        skills: all
          .filter(({ slug }) => granted.has(slug))
          .map(({ slug, title }) => ({ slug, title, summary: "" })),
      });
    if (path === SKILLS_PATH)
      return skillsResponse(
        all.map(({ slug, title, owner }) => ({
          slug,
          title,
          ownerUserId: owner,
          grantedTo: granted.has(slug) ? [BOT.id] : [],
          switchedOffOn: off.has(slug) ? [BOT.id] : [],
          usableOnYourBots: true,
        })),
      );
    if (url.includes("/handoff"))
      return Response.json({
        handoff: {
          enabled: true,
          canGrant: false,
          reachable: [],
          grantable: true,
        },
      });
    const bots = answerBotsList(url, init, { visible: [] });
    if (bots) return bots;
    return meResponse({
      user: { id: "me", role: "user", email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
}

/*
 * The app's own client, as the app runs: the switch's write draws and refreshes through it
 * (`setPluginGrantMutationOptions(queryClient)`), so a client of the test's own would never see the
 * server's answer read again. Emptied after each test.
 */
afterEach(() => queryClient.clear());

function draw() {
  const client = queryClient;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <SkillsSections agent={BOT} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const checked = (element: HTMLElement) => element.getAttribute("aria-checked");

test("your own skill is on for your Bot without a grant, and its switch off is a real off that holds", async () => {
  const writes: string[] = [];
  serving({ redesign: true, off: ["plan"], writes });
  const view = draw();
  // Not granted, not switched off: on, since your conversations with the Bot offer it.
  const recap = await view.findByRole("switch", { name: "Recap" });
  await waitFor(() => expect(checked(recap)).toBe("true"));
  // Switched off here before: off.
  expect(checked(view.getByRole("switch", { name: "Plan" }))).toBe("false");

  fireEvent.click(recap);
  await waitFor(() => expect(writes).toEqual(["DELETE recap"]));
  // Once the server has answered and every read is read again, it stays off.
  await waitFor(() =>
    expect(checked(view.getByRole("switch", { name: "Recap" }))).toBe("false"),
  );
  // Pressable again once the server has answered.
  await waitFor(() =>
    expect(
      view.getByRole("switch", { name: "Recap" }).hasAttribute("data-disabled"),
    ).toBe(false),
  );

  fireEvent.click(view.getByRole("switch", { name: "Recap" }));
  await waitFor(() => expect(writes).toEqual(["DELETE recap", "PUT recap"]));
  await waitFor(() =>
    expect(checked(view.getByRole("switch", { name: "Recap" }))).toBe("true"),
  );
});

test("today's design draws the Bot's grants as before", async () => {
  const writes: string[] = [];
  serving({ redesign: false, granted: ["plan"], writes });
  const view = draw();
  const plan = await view.findByRole("switch", { name: "Plan" });
  await waitFor(() => expect(checked(plan)).toBe("true"));
  expect(checked(view.getByRole("switch", { name: "Recap" }))).toBe("false");
});
