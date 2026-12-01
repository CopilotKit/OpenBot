import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * While its Bot works, a conversation in the sidebar says what the Bot is doing on a muted line of
 * its own under the row's text, as the Grok Bot app lists a Bot's live status under its name. The
 * row's age waits for the pointer or the keyboard, and a screen reader reads it all the time.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function row(busy: boolean, status?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return render(
    <QueryClientProvider client={client}>
      <ChannelItemContent
        busy={busy}
        status={status}
        emphasis="agent"
        lastMessageAt="2m"
        name="Personal Assistant"
        participantIds={["bot-1"]}
        title="Plan the trip"
      />
    </QueryClientProvider>,
  );
}

test("a conversation whose Bot is working says Working on a line under its text", () => {
  const view = row(true);
  const status = view.container.querySelector("[data-slot=status]");
  expect(status?.textContent).toBe("Working");
  expect(status?.className).toContain("text-muted-foreground");
});

test("a row says the status it is given, such as the Bot it waits on", () => {
  const view = row(true, "Waiting on Research Bot");
  expect(view.getByText("Waiting on Research Bot")).toBeTruthy();
  expect(view.queryByText("Working")).toBeNull();
});

test("once the Bot is done, the status line goes", () => {
  const view = row(false);
  expect(view.container.querySelector("[data-slot=status]")).toBeNull();
});

test("the age shows on hover or keyboard focus, and a screen reader always reads it", () => {
  for (const busy of [false, true]) {
    const view = row(busy);
    const age = view.getByText("2m");
    const names = age.className.split(" ");
    expect(names).toContain("sr-only");
    expect(names).toContain("group-hover/row:not-sr-only");
    expect(names).toContain("group-focus-visible/row:not-sr-only");
    cleanup();
  }
});
