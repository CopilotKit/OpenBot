import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { Activity, StrictMode, useState } from "react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { TYPING_MAX_SECONDS, useTypedReveal } from "@/lib/typed-reveal";
import { settleReactWork } from "./settle-react-work";

/**
 * A conversation's new name types into its sidebar row, and the row is named by the whole name the
 * whole time: a screen reader, and anything that finds the row by its role and name, never reads a
 * fragment. And a reveal stopped part-way ends on the whole name, never on the letters it had.
 *
 * Run 48840641378 (the backend's End to end, Dec 11): the lighthouse conversation was named while
 * its reply landed, its row stopped at "Typical" of "Typical Rocky Coast Lighthouse Height", and
 * stayed named "Personal Assistant, Typical now" for the 30 s the journey waited.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const NAME = "Typical Rocky Coast Lighthouse Height";

/** The sidebar row as `Channel` draws it: the reveal hook feeding the row's content, in a link. */
function Row({ summary }: { summary?: string }) {
  const revealed = useTypedReveal(summary);
  return (
    <a href="/channel/channel_1">
      <ChannelItemContent
        displayedTitle={revealed.text || "New conversation"}
        emphasis="agent"
        name="Personal Assistant"
        participantIds={["personal-assistant"]}
        revealing={revealed.typing}
        title={summary || "New conversation"}
        view="compact"
      />
    </a>
  );
}

let name: (summary: string) => void = () => {};
let show: (visible: boolean) => void = () => {};

function Sidebar() {
  const [summary, setSummary] = useState<string | undefined>(undefined);
  const [visible, setVisible] = useState(true);
  name = setSummary;
  show = setVisible;
  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <Row summary={summary} />
    </Activity>
  );
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <Sidebar />
      </QueryClientProvider>
    </StrictMode>,
  );
}

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** What the row draws: its text with what only a screen reader reads left out. */
function drawn(view: ReturnType<typeof render>): string {
  const link = view.getByRole("link");
  const clone = link.cloneNode(true) as HTMLElement;
  for (const hidden of clone.querySelectorAll(".sr-only")) hidden.remove();
  return clone.textContent ?? "";
}

test("while a new name types in, the row is named by the whole name", async () => {
  const view = mount();
  await act(async () => name(NAME));
  await wait(60);
  // Part-way: fewer letters drawn than the name has...
  expect(drawn(view)).not.toContain(NAME);
  expect(view.container.querySelector('[data-slot="typed-title"]')).not.toBe(
    null,
  );
  // ...and the whole name said.
  expect(
    view.getByRole("link", { name: `Personal Assistant, ${NAME}` }),
  ).toBeTruthy();
  await wait(TYPING_MAX_SECONDS * 1000 + 200);
  expect(drawn(view)).toContain(NAME);
});

test("a reveal stopped part-way ends on the whole name, not on the letters it had", async () => {
  const view = mount();
  await act(async () => name(NAME));
  await wait(60);
  expect(drawn(view)).not.toContain(NAME);
  // Its effect cleaned up and set up again with no new name: hidden and shown, as an `Activity`
  // does, and as anything that re-runs the effect does.
  await act(async () => show(false));
  await act(async () => show(true));
  await wait(TYPING_MAX_SECONDS * 1000 + 200);
  expect(drawn(view)).toContain(NAME);
  expect(
    view.getByRole("link", { name: `Personal Assistant, ${NAME}` }),
  ).toBeTruthy();
  expect(view.container.querySelector('[data-slot="typed-title"]')).toBe(null);
});
