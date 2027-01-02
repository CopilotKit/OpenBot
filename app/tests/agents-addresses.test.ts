import { expect, test } from "bun:test";
import { Route as AgentsRoute } from "@/routes/_authed/_app/agents/index";
import { Route as BotAgentsRoute } from "@/routes/_authed/_app/bots.$agentId.agents";
import { redirectedBy } from "./legacy-address";

/*
 * OpenBot has no Agents pages: a person has Bots, and a Bot's model is all they choose. The old
 * addresses still lead somewhere: `/agents` to the Bots, its old links to New Bot and to a Bot's
 * page, and a Bot's own Agents address to that Bot's page.
 */

test("/agents goes to the Bots, and its old links to New Bot and to a Bot's page", async () => {
  expect(await redirectedBy(AgentsRoute)).toMatchObject({
    to: "/bots",
    replace: true,
  });
  const created = await redirectedBy(AgentsRoute, { search: { new: true } });
  expect(created.to).toBe("/bots");
  expect(created.search).toEqual({ new: true });
  const opened = await redirectedBy(AgentsRoute, {
    search: { agent: "agent_1" },
  });
  expect(opened.to).toBe("/bots/$agentId");
  expect(opened.params).toEqual({ agentId: "agent_1" });
});

test("a Bot's Agents address goes to that Bot, opening Profile in the new design", async () => {
  const params = { agentId: "agent_1" };
  const today = await redirectedBy(BotAgentsRoute, { params });
  expect(today.to).toBe("/bots/$agentId");
  expect(today.params).toEqual(params);
  expect(today.replace).toBe(true);
  expect(today.search).toBeUndefined();
  expect(
    await redirectedBy(BotAgentsRoute, { params, redesign: true }),
  ).toMatchObject({
    to: "/bots/$agentId",
    params,
    search: { settings: "profile" },
    replace: true,
  });
});
