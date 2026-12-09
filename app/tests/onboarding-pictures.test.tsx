import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { BusinessReel } from "@/components/onboarding/demos/business-reel";
import { IntroReel } from "@/components/onboarding/demos/intro-reel";
import { agentKeys } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Onboarding's pictures are reels drawn in code to the designers' videos (docs/design-system.md,
 * "Animate in code"): one picture to assistive technology, with nothing inside to reach, each scene
 * captioned in words, the Bot computer's scene left out where there is none, and standing still
 * when less motion is asked for, on a moment that shows what the scene is about.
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

/** With less motion asked for. */
const still = (children: ReactNode) => (
  <MotionConfig reducedMotion="always">{children}</MotionConfig>
);

/** The scenes a reel plays, read from its dots, one a scene. */
const dots = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll(
    "[data-onboarding-reel] > [aria-hidden] > span",
  );

const REQUEST =
  "Find somewhere near the office for a team dinner on Friday, for eight.";

test("the intro reel plays three scenes, starting with the welcome, captioned in words", () => {
  const view = render(withQueries(<IntroReel />));

  expect(dots(view)).toHaveLength(3);
  const reel = view.container.querySelector("[data-intro-reel]");
  expect(reel?.getAttribute("data-scene")).toBe("welcome");
  expect(
    view.getByText(
      "Ask in plain words. A Bot does the work and tells you when it's done.",
    ),
  ).toBeTruthy();
  // One picture, said in words.
  expect(
    view.getByRole("img", {
      name: "A message box where somebody asks a Bot to find somewhere near the office for a team dinner on Friday, for eight.",
    }),
  ).toBeTruthy();
  // A picture and its caption: nothing in the reel to press.
  expect(
    view.container.querySelectorAll("button, a, input, textarea, [tabindex]"),
  ).toHaveLength(0);
});

test("without a Bot computer, the intro reel plays two scenes", () => {
  const view = render(withQueries(<IntroReel computer={false} />));

  expect(dots(view)).toHaveLength(2);
  expect(
    view.container.querySelector('[data-slide-dot="computer"]'),
  ).toBeNull();
  expect(view.queryByText("Scale Your Marketing")).toBeNull();
});

test("OpenBot for Business's reel plays two scenes, where it runs and the teams it serves", () => {
  const view = render(withQueries(<BusinessReel />));

  expect(dots(view)).toHaveLength(2);
  const reel = view.container.querySelector('[data-demo="self-host"]');
  expect(reel?.getAttribute("data-scene")).toBe("deploy");
  expect(
    view.getByText(
      /^Deploy self-hosted or in the cloud\. That's .+ for Business\.$/,
    ),
  ).toBeTruthy();
  for (const name of [
    "Kubernetes",
    "AWS",
    "GCP",
    "Azure",
    "Team 1",
    "Policies",
  ])
    expect(view.getByText(name)).toBeTruthy();
  expect(
    view.container.querySelectorAll("button, a, input, textarea, [tabindex]"),
  ).toHaveLength(0);
});

test("the reels are drawn, not played: no video and no picture in them", () => {
  for (const reel of [
    <IntroReel key="intro" />,
    <BusinessReel key="business" />,
  ]) {
    const view = render(withQueries(reel));
    expect(
      view.container.querySelector("[data-onboarding-reel]"),
    ).not.toBeNull();
    expect(view.container.querySelectorAll("video, img, canvas")).toHaveLength(
      0,
    );
    view.unmount();
  }
});

test("with less motion asked for, the intro reel stands still on the request typed, before it is sent", () => {
  const moving = render(withQueries(<IntroReel />));
  // Playing, it opens on the empty message box.
  expect(moving.container.textContent).not.toContain(REQUEST);
  moving.unmount();

  const view = render(withQueries(still(<IntroReel />)));
  expect(view.container.textContent).toContain(REQUEST);
  expect(
    view.container
      .querySelector("[data-intro-reel]")
      ?.getAttribute("data-scene"),
  ).toBe("welcome");
});

test("with less motion asked for, the business reel stands still with both ways to run it on screen", () => {
  const view = render(withQueries(still(<BusinessReel />)));
  expect(
    view.container
      .querySelector('[data-demo="self-host"]')
      ?.getAttribute("data-scene"),
  ).toBe("deploy");
  // Both cards are in, at full strength.
  for (const name of ["Kubernetes", / Cloud$/]) {
    const card = view
      .getByText(name)
      .closest('[style*="opacity"]') as HTMLElement;
    expect(card.style.opacity).toBe("1");
  }
});
