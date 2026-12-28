import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RuleRow } from "@/components/approvals/rules";
import type { ApprovalRuleRow } from "@/lib/approvals";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The move rule can be the organization's: an organization rule the server marks as the move rule
 * (`moveHold`). It shows as the move row, not as an ordinary rule: what it does, in place of its
 * behaviour, which is never offered. An admin can remove it from the organization's rules; a member
 * sees it and can't.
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

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const bots = answerBotsList(input, init, {
      visible: [{ id: "expenses", name: "Expenses" }],
    });
    if (bots) return bots;
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

const ORG_HOLD_TEXT =
  "This Bot can't reach the web or apps until an admin removes the rule that asks before every change, in the organization's approval rules.";

const orgHold = (marked: boolean): ApprovalRuleRow => ({
  id: "move-held-to-ask:organization:expenses",
  botId: "expenses",
  toolRef: "*",
  effect: "write",
  scope: "*",
  behaviour: "ask",
  ...(marked ? { moveHold: true } : {}),
});

function draw(row: ApprovalRuleRow, locked: boolean, onRevoke = () => {}) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RuleRow
        disabled={false}
        locked={locked}
        onChange={() => {}}
        onRevoke={onRevoke}
        rule={row}
        team
      />
    </QueryClientProvider>,
  );
}

const fixed = (select: HTMLElement) =>
  select.hasAttribute("disabled") ||
  select.hasAttribute("data-disabled") ||
  select.getAttribute("aria-disabled") === "true";

test("on the organization's rules, an admin sees the organization's move rule as the move row and can remove it", async () => {
  serving();
  let removed = 0;
  const view = draw(orgHold(true), false, () => {
    removed += 1;
  });
  expect(await view.findByText(ORG_HOLD_TEXT)).toBeTruthy();
  expect(
    fixed(view.getByRole("combobox", { name: "Behaviour for Any action" })),
  ).toBe(true);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Remove" }));
  expect(removed).toBe(1);
});

test("a member sees the organization's move rule as the move row, with nothing to remove", async () => {
  serving();
  const view = draw(orgHold(true), true);
  expect(await view.findByText(ORG_HOLD_TEXT)).toBeTruthy();
  expect(view.queryByText("Locked")).toBeNull();
  expect(view.queryByRole("button", { name: "Remove" })).toBeNull();
});

test("an organization rule the server doesn't mark reads as any other", async () => {
  serving();
  const view = draw(orgHold(false), false);
  const select = await view.findByRole("combobox", {
    name: "Behaviour for Any action",
  });
  expect(fixed(select)).toBe(false);
  expect(view.queryByText(ORG_HOLD_TEXT)).toBeNull();
});
