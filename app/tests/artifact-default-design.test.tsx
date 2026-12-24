import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  EXAMPLE_DASHBOARD,
  EXAMPLE_DOCUMENT,
} from "@openbot/shared/artifacts/examples";
import type {
  DashboardContent,
  DocumentContent,
  SlidesContent,
} from "@openbot/shared/artifacts/kinds";
import { scheme } from "@openbot/tokens/scheme";
import { cleanup, render } from "@testing-library/react";
import { ArtifactKindView } from "@/components/artifacts/kinds";
import { pageTheme } from "@/lib/artifacts/bridge/host";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/*
 * A deck the Business Intelligence Bot made with no theme came back black and white (OpenBot
 * Desktop 1.2.14): with nothing set, an artifact was drawn in the app's own tokens, whose `primary`
 * is ink. Now a deck, dashboard or document nobody themed is drawn in the default design, "Ink and
 * blue": the brand blue (`chart-1`) as its `primary`, an ink title slide, sections on the blue. A
 * theme the Bot or the person sets still wins, whole.
 */

const DECK: SlidesContent = {
  slides: [
    {
      layout: "title",
      blocks: [{ type: "title", text: "Weekly business review" }],
    },
    {
      layout: "section",
      blocks: [{ type: "title", text: "Where people drop off" }],
    },
    {
      layout: "title-body",
      blocks: [
        { type: "title", text: "The numbers" },
        { type: "text", text: "84 of 176 openers started a task." },
      ],
    },
  ],
};

// The examples Bots are shown, which set no theme, as a Bot's own artifact usually doesn't.
const DASHBOARD: DashboardContent = EXAMPLE_DASHBOARD;
const DOCUMENT: DocumentContent = EXAMPLE_DOCUMENT;

/** The root a kind draws inside: the theme's custom properties and what it says it is drawn in. */
function scopes(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLElement>('[data-slot="artifact-theme"]'),
  ];
}

function slides(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>('[data-slot="slide"]')];
}

test("a deck nobody themed is drawn in Ink and blue: the brand blue, an ink title, a blue section", () => {
  const { container } = render(
    <ArtifactKindView content={DECK} kind="slides" mode="thumbnail" />,
  );
  const [scope] = scopes(container);
  expect(scope?.dataset.design).toBe("ink-and-blue");
  expect(scope?.style.getPropertyValue("--primary")).toBe(
    scheme.light["chart-1"],
  );
  expect(slides(container)[0]?.dataset.background).toBe("inverse");
});

test("every slide of an unthemed deck takes the default's background for its layout", () => {
  const { container } = render(
    <ArtifactKindView content={DECK} kind="slides" mode="view" />,
  );
  // The deck shows one slide at a time; the rail draws each, in order, after it.
  const drawn = slides(container).map((slide) => [
    slide.dataset.layout,
    slide.dataset.background,
  ]);
  expect(drawn).toContainEqual(["title", "inverse"]);
  expect(drawn).toContainEqual(["section", "primary"]);
  expect(drawn).toContainEqual(["title-body", "default"]);
});

test("in dark mode the default takes the dark scheme's brand blue, and the title stays ink", () => {
  document.documentElement.classList.add("dark");
  const { container } = render(
    <ArtifactKindView content={DECK} kind="slides" mode="thumbnail" />,
  );
  expect(scopes(container)[0]?.style.getPropertyValue("--primary")).toBe(
    scheme.dark["chart-1"],
  );
  // `inverse` is the light text colour on a dark page: the title takes the dark ground, ink.
  expect(slides(container)[0]?.dataset.background).toBe("default");
});

test("a dashboard and a document nobody themed are drawn in the default too", () => {
  for (const view of [
    <ArtifactKindView
      content={DASHBOARD}
      kind="dashboard"
      key="d"
      mode="view"
    />,
    <ArtifactKindView content={DOCUMENT} kind="document" key="o" mode="view" />,
  ]) {
    const { container, unmount } = render(view);
    const [scope] = scopes(container);
    expect(scope?.dataset.design).toBe("ink-and-blue");
    expect(scope?.style.getPropertyValue("--primary")).toBe(
      scheme.light["chart-1"],
    );
    unmount();
  }
});

test("a theme the Bot or the person sets wins over the default, whole", () => {
  const themed: SlidesContent = {
    ...DECK,
    theme: { colors: { primary: "#c2410c" } },
  };
  const { container } = render(
    <ArtifactKindView content={themed} kind="slides" mode="view" />,
  );
  for (const scope of scopes(container)) {
    expect(scope.dataset.design).toBeUndefined();
    expect(scope.style.getPropertyValue("--primary")).toBe("#c2410c");
  }
  // Its slides keep the plain background they name none of: the default's layouts don't apply.
  for (const slide of slides(container)) {
    expect(slide.dataset.background).toBe("default");
  }
});

test("a theme a viewer passes wins over the default the same way", () => {
  const { container } = render(
    <ArtifactKindView
      content={DOCUMENT}
      kind="document"
      mode="view"
      theme={{ colors: { primary: "#0f766e" } }}
    />,
  );
  const [scope] = scopes(container);
  expect(scope?.dataset.design).toBeUndefined();
  expect(scope?.style.getPropertyValue("--primary")).toBe("#0f766e");
});

test("a page artifact is given the default's brand blue with the rest of OpenBot's theme", () => {
  document.documentElement.style.setProperty("--primary", "oklch(0.2 0 0)");
  document.documentElement.style.setProperty("--background", "oklch(1 0 0)");
  const theme = pageTheme();
  expect(theme.tokens.primary).toBe(scheme.light["chart-1"]);
  expect(theme.tokens.background).toBe("oklch(1 0 0)");
  document.documentElement.style.removeProperty("--primary");
  document.documentElement.style.removeProperty("--background");
});
