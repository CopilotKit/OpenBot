import { expect, test } from "bun:test";
import { Route as AgentsRoute } from "@/routes/_authed/_app/agents/index";
import { Route as BotAgentsRoute } from "@/routes/_authed/_app/bots.$agentId.agents";
import { redirectOf } from "./route-redirect";

/*
 * OpenBot has no Agents pages: a person has Bots, and a Bot's model is all they choose. The old
 * addresses still lead somewhere: `/agents` to the Bots, its old links to New Bot and to a Bot's
 * page, and a Bot's own Agents address to that Bot's page.
 */

test("/agents goes to the Bots, and its old links to New Bot and to a Bot's page", async () => {
  expect((await redirectOf(AgentsRoute as never, { search: {} }))?.to).toBe(
    "/bots",
  );
  const created = await redirectOf(AgentsRoute as never, {
    search: { new: true },
  });
  expect(created?.to).toBe("/bots");
  expect(created?.search).toEqual({ new: true });
  const opened = await redirectOf(AgentsRoute as never, {
    search: { agent: "agent_1" },
  });
  expect(opened?.to).toBe("/bots/$agentId");
  expect(opened?.params).toEqual({ agentId: "agent_1" });
});

test("a Bot's Agents address goes to the Bot's page", async () => {
  const options = await redirectOf(BotAgentsRoute as never, {
    params: { agentId: "agent_1" },
  });
  expect(options?.to).toBe("/bots/$agentId");
  expect(options?.params).toEqual({ agentId: "agent_1" });
});
