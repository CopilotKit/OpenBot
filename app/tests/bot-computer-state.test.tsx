import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { BotComputerState } from "@/components/bot-profile/computer-state";
import { computerKeys } from "@/lib/computers/queries";
import { COMPUTER_STATE_WORDS } from "@/lib/computers/state-words";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * The top of a Bot's Computer page says whether its computer is on, read without waking it.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(state: string | null, botComputers = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(deploymentKeys.capabilities(), { botComputers });
  if (state !== null)
    client.setQueryData(computerKeys.status("atlas"), {
      botId: "atlas",
      state,
    });
  return render(
    <QueryClientProvider client={client}>
      <BotComputerState agentId="atlas" />
    </QueryClientProvider>,
  );
}

test("a computer that is off says so, and when it starts", () => {
  const view = draw("absent");
  expect(view.getByText(COMPUTER_STATE_WORDS.off)).toBeTruthy();
  expect(view.getByText("It starts when this Bot next needs it.")).toBeTruthy();
});

test("each state the server sends has its own word, the one every place uses", () => {
  for (const [state, word] of [
    ["starting", COMPUTER_STATE_WORDS.starting],
    ["ready", COMPUTER_STATE_WORDS.ready],
    ["unreachable", COMPUTER_STATE_WORDS.unreachable],
  ] as const) {
    const view = draw(state);
    expect(view.getByText(word)).toBeTruthy();
    cleanup();
  }
});

test("a state this app doesn't know, or no computers for Bots, draws nothing", () => {
  expect(draw("hibernating").container.textContent).toBe("");
  cleanup();
  expect(draw("absent", false).container.textContent).toBe("");
});
