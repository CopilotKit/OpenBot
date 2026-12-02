import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * While its Bot works, a conversation in the sidebar says what the Bot is doing at the right, in
 * place of its age, with no line added: the row keeps its height when work starts or stops. With a
 * mouse the age waits for the pointer or the keyboard; on touch and in the narrow sheet it shows at
 * rest; a screen reader reads it all the time.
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

test("a conversation whose Bot is working says Working where its age goes", () => {
  const view = row(true);
  const status = view.container.querySelector("[data-slot=status]");
  expect(status?.textContent).toBe("Working");
  expect(status?.className).toContain("text-muted-foreground");
  // On the name's line, at its right: no line of its own.
  expect(status?.parentElement?.textContent).toContain("Personal Assistant");
  // The age is still said, not drawn.
  expect(view.getByText("2m").className).toBe("sr-only");
});

test("a row says the status it is given, such as the Bot it waits on", () => {
  const view = row(true, "Waiting on Research Bot");
  expect(view.getByText("Waiting on Research Bot")).toBeTruthy();
  expect(view.queryByText("Working")).toBeNull();
});

test("a row has as many lines working as idle", () => {
  // The lines of the row's text column: the name's line and the title's.
  const lines = (busy: boolean) => {
    const view = row(busy);
    const count =
      view.getByText("Plan the trip").parentElement?.childElementCount;
    cleanup();
    return count;
  };
  expect(lines(false)).toBe(2);
  expect(lines(true)).toBe(2);
});

test("once the Bot is done, the age comes back and the status goes", () => {
  const view = row(false);
  expect(view.container.querySelector("[data-slot=status]")).toBeNull();
  expect(view.getByText("2m")).toBeTruthy();
});

test("the age shows on hover or focus with a mouse, and at rest on touch and in the narrow sheet", () => {
  const view = row(false);
  const names = view.getByText("2m").className.split(" ");
  expect(names).toContain("sr-only");
  expect(names).toContain("group-hover/row:not-sr-only");
  expect(names).toContain("group-focus-visible/row:not-sr-only");
  expect(names).toContain("pointer-coarse:not-sr-only");
  expect(names).toContain("max-md:not-sr-only");
});
