import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { RuleRowsEditor } from "@/components/approvals/describe-rules";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import type { ApprovalRuleInput } from "@/lib/approvals";
import {
  answerBotsPage,
  botListReads,
  idReads,
  largeOrganization,
} from "./bots-list-server";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin, Approvals, rules written from a description: each rule's Bot is picked from every Bot in
 * the organization. The picker was a select holding all of them, read a hundred at a time before
 * the rules drew. Now it opens on the first page by name and asks the server as a name is typed,
 * and a Bot a rule already names is read by id, wherever it falls by name.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const rule = (botId: string): ApprovalRuleInput => ({
  toolRef: "composio-gmail/*",
  effect: "write",
  scope: "*",
  botId,
  behaviour: "ask",
});

test("each rule's Bot is named by id, found by typing, and picked without reading every Bot", async () => {
  const paths: string[] = [];
  idReads.length = 0;
  const organization = largeOrganization();
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      paths.push(`${url.pathname}${url.search}`);
      return (
        answerBotsPage(input, init, organization) ??
        Response.json({ detail: "Not here." }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;

  let latest: ApprovalRuleInput[] = [];
  function Editor() {
    const [rules, setRules] = useState([
      rule("ga-200"),
      rule("*"),
      rule("ops-*"),
    ]);
    latest = rules;
    return <RuleRowsEditor onChange={setRules} problems={[]} rules={rules} />;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <Editor />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );

  // Each rule's Bot field, by the id its label points at.
  const pickers = () =>
    [1, 2, 3].map((row) =>
      view.container.querySelector<HTMLElement>(`#team-rule-${row}-botId`),
    );
  // A Bot past the first page, by id, with whose it is; every Bot; and a pattern, as written.
  await waitFor(() =>
    expect(pickers()[0]?.textContent).toContain(
      "General Assistant (Person 200)",
    ),
  );
  expect(pickers()[1]?.textContent).toContain("Every Bot");
  expect(pickers()[2]?.textContent).toContain("ops-*");
  // Nothing listed until a picker is opened.
  expect(botListReads(paths)).toEqual([]);
  // The Bots the rules name, by id.
  expect(idReads.map((read) => read.ids)).toContainEqual(["ga-200"]);

  const user = userEvent.setup({ document });
  await user.click(pickers()[1] as HTMLElement);
  await view.findByRole("option", { name: "Assistant 00 (Person 000)" });
  await user.type(
    await view.findByRole("combobox", { name: "Search Bots" }),
    "zeph",
  );
  await user.click(await view.findByRole("option", { name: "Zephyr Ledger" }));
  await waitFor(() => expect(latest[1]?.botId).toBe("zephyr"));

  const lists = botListReads(paths);
  expect(lists.length).toBeGreaterThan(0);
  for (const query of lists) {
    expect(query.get("cursor")).toBeNull();
    expect(query.get("orderBy")).toBe("name");
  }
  expect(lists.some((query) => query.get("search") === "zeph")).toBe(true);
});
