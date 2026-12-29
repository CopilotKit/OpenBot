import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { RuleRow } from "@/components/approvals/rules";
import type { ApprovalRuleRow } from "@/lib/approvals";
import { APPS_PATH, appBody } from "./apps-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * AN APPROVAL NAMES AN APP THE WAY THE APPS PAGE DOES.
 *
 * FOUND IN DOGFOODING (16 Dec 2026): a person added an MCP server by its address as "Claude on Ben's
 * Mac". Its approval rules read "Any action on claude on ben s mac": the app's key, read back into
 * words, because the line that names an app an approval acts on had only the key to go on. Every such
 * line now takes the names the apps list gives (`useAppTitleOf`), so a rule, its card, the waiting
 * line and a conversation's allowances say "Claude on Ben's Mac". The fake of OpenBot's API answers
 * listApps at the fetch boundary in the API's own shape (`apps-api.ts`).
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

const KEY = "claude-on-ben-s-mac";
const TITLE = "Claude on Ben's Mac";

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.test");
    if (url.pathname === APPS_PATH)
      return Response.json({
        apps: [
          appBody({
            id: KEY,
            title: TITLE,
            url: "https://mcp.example.com/mcp",
            provenance: "custom",
            signIn: true,
            tools: [{ name: "run_command" }],
          }),
        ],
        nextCursor: null,
      });
    const bots = answerBotsList(input, init, { visible: [] });
    if (bots) return bots;
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

const rule = (overrides: Partial<ApprovalRuleRow>): ApprovalRuleRow =>
  ({
    id: "rule",
    botId: "*",
    toolRef: `${KEY}/*`,
    effect: "*",
    scope: KEY,
    behaviour: "allow",
    ...overrides,
  }) as ApprovalRuleRow;

function draw(row: ApprovalRuleRow) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RuleRow
        disabled={false}
        onChange={() => {}}
        onRevoke={() => {}}
        rule={row}
      />
    </QueryClientProvider>,
  );
}

test("a rule on an app added by its address names the app as it was named", async () => {
  serving();
  const any = draw(rule({ id: "any" }));
  expect(await any.findByText(`Any action on ${TITLE}`)).toBeTruthy();
  expect(any.container.textContent ?? "").not.toContain("ben s mac");
  cleanup();

  const one = draw(rule({ id: "one", toolRef: `${KEY}/run_command` }));
  expect(await one.findByText(`Run command on ${TITLE}`)).toBeTruthy();
  expect(one.container.textContent ?? "").not.toContain("ben s mac");
});

test("a card and its waiting line name the app by the name the apps list gives", () => {
  const action = { toolRef: `${KEY}/run_command`, scope: KEY };
  const titleOf = (key: string) => (key === KEY ? TITLE : undefined);
  expect(approvalPhrase(action, undefined, titleOf)).toBe(
    `run command on ${TITLE}`,
  );
  // Until the list arrives, or for an app not on it, the app is named from its key as before.
  expect(approvalPhrase(action)).toBe("run command on claude on ben s mac");
});
