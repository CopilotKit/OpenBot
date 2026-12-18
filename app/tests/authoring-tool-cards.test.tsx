import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { BOT_CREATOR_SLUG } from "@/lib/agents/proposal";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ActiveBotProvider, useActiveBot } from "@/lib/copilot/active-bot";
import { BotTools } from "@/lib/copilot/bot-tools";
import { SkillTools } from "@/lib/copilot/skill-tools";
import { SKILL_CREATOR_SLUG } from "@/lib/skills/proposal";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerAppsApi } from "./apps-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";
import { SKILLS_PATH, skillsResponse, type TodaySkill } from "./skills-api";

/**
 * The cards and answers of the two authoring tools, drawn by what the SDK actually keeps.
 *
 * The SDK registers a tool once, when its name or `available` changes, and never again when its
 * renderer or handler does. Both hooks turn on when the Bot's grant arrives, which is the same render
 * that first asks for the roster and the skills, so anything the kept renderer or handler read from
 * that render was the empty list from before those queries came back. The card for a coworker named
 * like one that already exists said "Create", not "Create ..., again"; the card for a skill that
 * would overwrite an existing one said "Create", not "Replace"; and `list_skills` told the Bot no
 * skills existed. This uses the real provider and the real hooks, so an SDK that changes how it
 * keeps tools is caught here too.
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
  queryClient.clear();
});

const BOT = "bot-a";
const ME = "user-1";

const existingBot = {
  id: "agent-1",
  name: "Researcher",
  title: "Research",
  roleDescription: "Looks things up.",
  avatarSeed: "researcher",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  hidden: false,
  pinned: false,
  assigned: false,
  systemOwned: false,
  mine: true,
};

const existingSkill: TodaySkill = {
  slug: "weekly-summary",
  ownerUserId: ME,
  title: "Weekly summary",
  summary: "Say what moved this week.",
  instructions: "List what moved this week.",
  grantedTo: [],
  tools: [],
};

/**
 * The server, with the roster and the skills held back until `release` is called, so they arrive
 * after the grant has turned the tools on: the order a first visit sees.
 */
function serving(grant: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (path === botGrantsPath(BOT))
        return botGrantsResponse({
          tools: [],
          skills: [
            { slug: grant, title: grant, summary: "", instructions: "" },
          ],
        });
      if (path === ME_PATH)
        return meResponse({
          user: { id: ME, email: "me@example.com", role: "user" },
        });
      const bots = answerBotsList(input, init, { visible: [existingBot] });
      if (bots) {
        await released;
        return bots;
      }
      if (path === SKILLS_PATH) {
        await released;
        return skillsResponse([existingSkill]);
      }
      const apps = answerAppsApi(input, init, {
        servers: [
          {
            id: "fernhill-seed-shop",
            title: "Fernhill Seed Shop",
            tools: [
              {
                name: "look_up_seed_stock",
                ref: "fernhill-seed-shop/look_up_seed_stock",
              },
            ],
          },
        ],
      });
      if (apps) return apps;
      if (path === "/api/plugins") {
        await released;
        return Response.json({
          catalogue: [],
          servers: [],
          skills: [],
          botsMayCallBack: false,
        });
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return () => release();
}

type Renderer = ComponentType<Record<string, unknown>>;
type Handler = (args: unknown, context: unknown) => Promise<unknown>;
/**
 * Read from the SDK when asked, not when Capture renders: the provider does not re-render its
 * consumers when a tool is added, so a read at render time sees the registry before the tool did.
 */
class Registry {
  copilotkit?: ReturnType<typeof useCopilotKit>["copilotkit"];
  renderer(name: string) {
    return this.copilotkit?.renderToolCalls.find(
      (candidate) => candidate.name === name,
    )?.render as Renderer | undefined;
  }
  handler(name: string) {
    return this.copilotkit?.getTool({ toolName: name })?.handler as
      | Handler
      | undefined;
  }
}

function Capture({ kept }: { kept: Registry }) {
  kept.copilotkit = useCopilotKit().copilotkit;
  return null;
}

function Declare() {
  useActiveBot(BOT);
  return null;
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ActiveBotProvider>
          <Declare />
          {children}
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

test("a proposed coworker named like an existing one says so", async () => {
  const release = serving(BOT_CREATOR_SLUG);
  const kept = new Registry();
  const tree = render(
    <Providers>
      <BotTools />
      <Capture kept={kept} />
    </Providers>,
  );
  await waitFor(() => expect(kept.renderer("save_bot")).toBeDefined());

  // The roster arrives after the grant turned the tool on.
  release();
  const Kept = kept.renderer("save_bot") as Renderer;
  tree.rerender(
    <Providers>
      <BotTools />
      <Capture kept={kept} />
      <Kept
        name="save_bot"
        args={{ name: "Researcher" }}
        status="inProgress"
        toolCallId="call-save-bot"
      />
    </Providers>,
  );

  await tree.findByText("Writing the Bot…");
  // Whoever asks for it, the roster has loaded by now.
  await waitFor(() =>
    expect(
      queryClient.getQueryData(agentListQueryOptions().queryKey),
    ).toHaveLength(1),
  );
  await tree.findByText("Create Researcher, again");
});

async function skillToolsLoaded() {
  const release = serving(SKILL_CREATOR_SLUG);
  const kept = new Registry();
  const drawn = (card?: ReactNode) => (
    <Providers>
      <SkillTools />
      <Capture kept={kept} />
      {card}
    </Providers>
  );
  const tree = render(drawn());
  await waitFor(() => {
    expect(kept.renderer("save_skill")).toBeDefined();
    expect(kept.handler("list_skills")).toBeDefined();
  });

  // The skills arrive after the grant turned the tools on.
  release();
  return { kept, tree, drawn };
}

test("a proposed skill that would overwrite an existing one says so", async () => {
  const { kept, tree, drawn } = await skillToolsLoaded();
  const Kept = kept.renderer("save_skill") as Renderer;
  tree.rerender(
    drawn(
      <Kept
        name="save_skill"
        args={{ slug: "weekly-summary" }}
        status="inProgress"
        toolCallId="call-save-skill"
      />,
    ),
  );

  await tree.findByText("Writing the skill…");
  // Whoever asks for them, the skills have loaded by now.
  await waitFor(() =>
    expect(
      queryClient.getQueryData(skillListQueryOptions().queryKey),
    ).toHaveLength(1),
  );
  await tree.findByText("Replace /weekly-summary");
});

test("the skill reads tell the Bot about skills that loaded after the tools turned on", async () => {
  const { kept } = await skillToolsLoaded();
  // What the model is told, from the handlers the SDK kept.
  const listed = await kept.handler("list_skills")?.({}, {});
  expect(String(listed)).toContain("/weekly-summary — Weekly summary (yours)");
  const read = await kept.handler("read_skill")?.(
    { slug: "weekly-summary" },
    {},
  );
  expect(String(read)).toContain("List what moved this week.");
});

/*
 * FOUND LIVE (stock Pydantic AI Bot, gpt-4o-mini): after the person answered its question, the Bot
 * asked read_skill for the seed shop's tool by name. Told only "there is no skill called that, call
 * list_skills", it listed skills and asked the person again (0 of 5 live replays); told the tool and
 * the search that loads it, it searched with the exact select: (5 of 5).
 */
test("a skill read of an app's tool is told the tool and the call that reaches it", async () => {
  const { kept } = await skillToolsLoaded();
  const read = String(
    await kept.handler("read_skill")?.(
      { slug: "fernhill-seed-shop__look_up_seed_stock" },
      {},
    ),
  );
  expect(read).toContain(
    'search_tools with "select:mcp__fernhill-seed-shop__look_up_seed_stock"',
  );
  expect(read).not.toContain("Call list_skills");
  // A name no skill and no tool answers to still points at the list of skills.
  const nothing = String(
    await kept.handler("read_skill")?.({ slug: "no-such-thing" }, {}),
  );
  expect(nothing).toContain("Call list_skills");
});
