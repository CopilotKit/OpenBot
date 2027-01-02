import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { settingsToolCardFor } from "@/components/settings-tools/settings-tool-card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { botFinish } from "@/lib/finish";
import { queryClient } from "@/query-client";
import { BOTS, CARD_CALLS, type CardCall } from "./card-bot-finish.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot named on a settings card is drawn in its own colour: the finish it saved, or, where it saved
 * none, the one its own seed gives, as the Bot's own page draws it. Never a colour made up from its
 * id. Each card is drawn from the tool's own shape (today's answer, and an older one in history as it
 * reads after a reload), and every orb is read by its `data-finish`.
 *
 * An old answer carries no seed and no finish: the card finds the Bot in the person's own Bot list
 * and draws it from there. A Bot that isn't in the list is drawn as a plain, neutral orb.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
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

/** One tool's card, drawn from its structured output as the conversation draws it. */
function draw(call: CardCall) {
  const Card = settingsToolCardFor(`mcp__openbot-settings__${call.tool}`);
  if (!Card) throw new Error(`no card for ${call.tool}`);
  queryClient.setQueryData(agentListQueryOptions().queryKey, BOTS as never);
  const root = createRootRoute({
    component: () => (
      <Card
        args={call.args}
        output={call.output}
        state="done"
        tool={call.tool}
      />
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

/** Each Bot's orb on the card: the Bot it draws, and the finish it is drawn in (null: neutral). */
async function orbs(view: ReturnType<typeof render>) {
  await waitFor(() =>
    expect(view.container.querySelector("[data-bot-orb]")).not.toBeNull(),
  );
  return Array.from(view.container.querySelectorAll("[data-bot-orb]")).map(
    (orb) => [
      orb.getAttribute("data-bot-orb"),
      orb.getAttribute("data-finish"),
    ],
  );
}

const call = (id: string): CardCall => {
  const found = CARD_CALLS.find((one) => one.id === id);
  if (!found) throw new Error(`no call ${id}`);
  return found;
};
const seedFinish = (seed: string) => botFinish(seed, null).finish.name;

test("get_my_bots draws each Bot in its saved finish, or its seed's where it saved none", async () => {
  expect(await orbs(draw(call("get-my-bots")))).toEqual([
    ["bot-ruby", "ruby"],
    ["bot-auto", seedFinish("inbox-helper-seed")],
  ]);
});

test("an old get_bot_usage answer finds each Bot in the person's list, and draws a stranger neutral", async () => {
  expect(await orbs(draw(call("get-bot-usage-old")))).toEqual([
    ["bot-listed", "cobalt"],
    ["bot-listed-auto", seedFinish("research-assistant-seed")],
    ["unknown", null],
  ]);
});

test("manage_bot_spend_limit draws its Bot in the finish the answer carries", async () => {
  expect(await orbs(draw(call("manage-bot-spend-limit")))).toEqual([
    ["bot-ruby", "ruby"],
  ]);
});

test("an old manage_bot_folders move draws the moved Bot from the person's list", async () => {
  expect(await orbs(draw(call("manage-bot-folders-old")))).toEqual([
    ["bot-listed", "cobalt"],
  ]);
});

test("get_run_usage draws each Bot in its saved finish, one with no look from the person's list, and a stranger neutral", async () => {
  expect(await orbs(draw(call("get-run-usage")))).toEqual([
    ["bot-ruby", "ruby"],
    ["bot-listed", "cobalt"],
    ["unknown", null],
  ]);
});

test("set_bot_models draws its Bot in the card's header in its seed's finish", async () => {
  expect(await orbs(draw(call("set-bot-models")))).toEqual([
    ["bot-auto", seedFinish("inbox-helper-seed")],
  ]);
});
