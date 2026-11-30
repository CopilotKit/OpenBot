import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntroReel } from "@/components/onboarding/demos/intro-reel";
import { agentKeys } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Welcome's picture is the designers' video, played as a reel of scenes: one picture to assistive
 * technology, with nothing inside to reach, each scene captioned in words, and the Bot computer's
 * scene left out where there is none.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The reel draws inside the app's query client, as it does on the page. */
function withQueries(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentKeys.list(false), []);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The scenes the reel plays, read from its dots, one a scene. */
const dots = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll("[data-intro-reel] > [aria-hidden] > span");

test("the intro reel plays three scenes, starting with the welcome, captioned in words", () => {
  const view = render(withQueries(<IntroReel />));

  expect(dots(view)).toHaveLength(3);
  const scene = view.container.querySelector("[data-scene]");
  expect(scene?.getAttribute("data-scene")).toBe("welcome");
  expect(
    view.getByText(
      "Ask in plain words. A Bot does the work and tells you when it's done.",
    ),
  ).toBeTruthy();
  // A picture and its caption: nothing in the reel to press.
  expect(
    view.container.querySelectorAll("button, a, input, textarea, [tabindex]"),
  ).toHaveLength(0);
});

test("without a Bot computer, the intro reel plays two scenes", () => {
  const view = render(withQueries(<IntroReel computer={false} />));

  expect(dots(view)).toHaveLength(2);
  expect(view.container.querySelector('[data-scene="computer"]')).toBeNull();
});
