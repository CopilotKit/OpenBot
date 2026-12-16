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
  ThemeOverride,
} from "@openbot/shared/artifacts/kinds";
import { cleanup, render } from "@testing-library/react";
import {
  ArtifactKindView,
  type ArtifactKindViewProps,
} from "@/components/artifacts/kinds";
import { contrastRatio } from "@/components/artifacts/kinds/theme-colors";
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
 * A LOOK A BOT CHOSE FOR ITS SUBJECT DRAWS AS DESIGNED, IN LIGHT AND IN DARK (16 Dec 2026).
 *
 * Bots are told to choose each artifact's colours for its subject, as Claude does
 * (shared/bot-prompt/artifacts.ts). Asked live, by hand, for three decks each, Opus 5.5 and GPT-6.2
 * Sol set themes the renderer drew wrong in three ways, each fixed for every artifact and every
 * theme, whoever set it. The themes below are theirs, as they wrote them.
 *
 * A THEME'S FONT THE VIEWER DOESN'T HAVE FALLS TO INTER, NEVER TO THE BROWSER'S SERIF (16 Dec 2026).
 *
 * Told to choose each artifact's look for its subject, Opus 5.5 set `"fontFamily": "Inter"` on a
 * deck (live, by hand), and the deck drew in Times: the app loads Inter as "Inter Variable", so
 * "Inter" named a font the device doesn't have, and a stack that names no font the browser has and
 * no generic family falls to the browser's default, a serif. The theme's own description promises
 * "Inter is used otherwise". So every theme's stack, body and headings, ends in the app's own sans
 * (`--font-sans`): a deck, a dashboard and a document alike, as a Bot or a person sets them.
 */

const THEME: ThemeOverride = {
  colors: { primary: "#1f3fff" },
  fontFamily: "Inter",
  headingFontFamily: "Brand Display",
};

const DECK: SlidesContent = {
  theme: THEME,
  slides: [
    {
      layout: "title",
      blocks: [{ type: "title", text: "OpenBot marketing strategy" }],
    },
  ],
};

const CASES: [string, ArtifactKindViewProps][] = [
  ["slides", { kind: "slides", content: DECK, mode: "view" }],
  [
    "dashboard",
    {
      kind: "dashboard",
      content: { ...EXAMPLE_DASHBOARD, theme: THEME } as DashboardContent,
      mode: "view",
    },
  ],
  [
    "document",
    {
      kind: "document",
      content: { ...EXAMPLE_DOCUMENT, theme: THEME } as DocumentContent,
      mode: "view",
    },
  ],
];

test.each(CASES)(
  "a %s whose theme names a font the viewer lacks ends its stack in the app's own sans",
  (_kind, props) => {
    const { container } = render(<ArtifactKindView {...props} />);
    const scopes = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-slot="artifact-theme"]',
      ),
    ];
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(scope.style.fontFamily).toBe("Inter, var(--font-sans)");
      expect(scope.style.getPropertyValue("--artifact-heading-font")).toBe(
        "Brand Display, var(--font-sans)",
      );
    }
  },
);

test("a theme's stack that ends in a generic family is kept as written", () => {
  const deck: SlidesContent = {
    ...DECK,
    theme: { fontFamily: "Georgia, serif" },
  };
  const { container } = render(
    <ArtifactKindView content={deck} kind="slides" mode="view" />,
  );
  const scope = container.querySelector<HTMLElement>(
    '[data-slot="artifact-theme"]',
  );
  expect(scope?.style.fontFamily).toBe("Georgia, serif");
});

/*
 * AN INVERSE SLIDE IN A DARK DECK IS DARK. GPT-6.2 Sol gave its Q3 finance review a dark layer and
 * its title slide `"background": "inverse"`; in dark mode `inverse` is the light text colour, and the
 * title slide drew pale, the one light slide in a dark deck. The default's own title slides already
 * took the dark ground there; now any inverse slide does, on a deck drawn dark. A deck whose theme
 * keeps a light surface stays light in a dark app, and its inverse slide stays ink.
 *
 * TEXT ON A DARK BRAND FILL IS LIGHT. The same deck kept its navy primary in dark mode; the text on
 * its section slides started from OpenBot's dark-scheme `primary-foreground` (ink) and was moved only
 * to 4.5:1, a dull mid grey. It is now the scheme's light text.
 */
const FINANCE: ThemeOverride = {
  colors: {
    primary: "#142D46",
    accent: "#14796F",
    background: "#F6F8FA",
    card: "#FFFFFF",
    muted: "#E6EEF2",
    foreground: "#172B3B",
    chart: ["#142D46", "#14796F", "#587990", "#B38445"],
  },
  dark: {
    primary: "#142D46",
    accent: "#66D0BC",
    background: "#101C27",
    card: "#182A39",
    muted: "#233A4A",
    foreground: "#F1F6FA",
    chart: ["#80A9D1", "#66D0BC", "#A3BCCE", "#E3BB79"],
  },
};

function financeDeck(theme: ThemeOverride): SlidesContent {
  return {
    theme,
    slides: [
      {
        layout: "title",
        background: "inverse",
        blocks: [{ type: "title", text: "Q3 2026 Finance Review" }],
      },
      {
        layout: "section",
        background: "primary",
        blocks: [{ type: "title", text: "Q4 outlook" }],
      },
    ],
  };
}

function drawnSlides(content: SlidesContent) {
  const { container } = render(
    <ArtifactKindView content={content} kind="slides" mode="view" />,
  );
  return [...container.querySelectorAll<HTMLElement>('[data-slot="slide"]')];
}

test("an inverse title slide is ink in light mode and the dark ground in a dark deck", () => {
  expect(drawnSlides(financeDeck(FINANCE))[0]?.dataset.background).toBe(
    "inverse",
  );
  cleanup();
  document.documentElement.classList.add("dark");
  expect(drawnSlides(financeDeck(FINANCE))[0]?.dataset.background).toBe(
    "default",
  );
});

test("a deck that keeps a light surface keeps its inverse title slide ink in a dark app", () => {
  document.documentElement.classList.add("dark");
  const light: ThemeOverride = { colors: FINANCE.colors };
  expect(drawnSlides(financeDeck(light))[0]?.dataset.background).toBe(
    "inverse",
  );
});

test("text on a dark brand fill in dark mode is the scheme's light text, not a dull grey", () => {
  document.documentElement.classList.add("dark");
  const section = drawnSlides(financeDeck(FINANCE))[1];
  const scope = section?.closest<HTMLElement>('[data-slot="artifact-theme"]');
  const fill = scope?.style.getPropertyValue("--primary") ?? "";
  const text = scope?.style.getPropertyValue("--primary-foreground") ?? "";
  expect(fill.toLowerCase()).toBe("#142d46");
  expect(contrastRatio(text, fill)).toBeGreaterThanOrEqual(10);
});

/*
 * THE BRAND COLOUR DRAWN AS INK READS ON THE SLIDE. The same deck's icons, step arrows and stat
 * callouts drew its navy on the dark slides and all but vanished. What draws the brand colour as ink
 * takes its nearest shade that reads at 3:1 on every surface, in light and in dark; the fill stays
 * the person's navy.
 */
test.each([false, true])(
  "the brand colour drawn as ink reads on every surface of the deck (dark app: %p)",
  (dark) => {
    if (dark) document.documentElement.classList.add("dark");
    const scope = drawnSlides(financeDeck(FINANCE))[1]?.closest<HTMLElement>(
      '[data-slot="artifact-theme"]',
    );
    const read = (name: string) => scope?.style.getPropertyValue(name) ?? "";
    expect(read("--primary").toLowerCase()).toBe("#142d46");
    for (const surface of ["--background", "--card", "--muted"])
      expect(
        contrastRatio(read("--artifact-primary-ink"), read(surface)),
      ).toBeGreaterThanOrEqual(3);
  },
);
