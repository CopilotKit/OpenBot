import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ToField } from "@/components/channels/to-field";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";

/**
 * A Bot offered in a new conversation's To: list is read as its name and what it does, once.
 *
 * Its orb named the Bot as well, so the option read "Tally Tally, Counts the figures", the same
 * slip a person's initials made ahead of their name (avatar-letters-unread.test.tsx). The orb
 * beside the name is a face, hidden from screen readers, as the chips above the list draw it.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const TALLY = {
  id: "tally",
  name: "Tally",
  title: "Counts the figures",
  avatarSeed: "tally",
} as AgentProfile;

test("a Bot in the To: list is named once, with what it does", () => {
  const client = new QueryClient();
  client.setQueryData(agentListQueryOptions().queryKey, [TALLY] as never);
  const view = render(
    <QueryClientProvider client={client}>
      <ToField
        bots={[]}
        fallbackName="Tally"
        inputRef={null}
        meId="me"
        onChange={() => undefined}
        onNewBot={() => undefined}
        onOpenChange={() => undefined}
        open
        people={[]}
        peopleOffered={false}
        roster={[TALLY]}
      />
    </QueryClientProvider>,
  );
  expect(
    view.getByRole("option", { name: "Tally Counts the figures" }),
  ).toBeTruthy();
});
