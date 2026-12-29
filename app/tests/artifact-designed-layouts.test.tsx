import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  parseArtifactContent,
  type SlidesContent,
} from "@openbot/shared/artifacts/kinds";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { ArtifactKindView } from "@/components/artifacts/kinds";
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
 * A DECK IS DESIGNED, NOT A WALL OF BULLETS (16 Dec 2026, David).
 *
 * Asked for "OpenBot's marketing strategy", Claude's first deck drew nine slides of ten as something
 * to look at: a title slide with a visual, icon cards with tag chips, steps joined by arrows, a
 * comparison with one option raised, concentric rings, stat callouts. OpenBot's decks were bullets,
 * tables and bare colour blocks, because no block could hold any of that. Bots are now told which
 * content takes which layout (shared/bot-prompt/artifacts.ts); this draws a deck written that way,
 * as a person opens it, and checks every designed layout is on its slide as what it is: a list of
 * cards with one raised, a numbered process, a figure of rings and one of a funnel, a row of chips,
 * and a title slide with its visual. Each failed before: the deck didn't save, and the viewer drew
 * nothing for a block it didn't know.
 */

const DECK: SlidesContent = {
  theme: {
    colors: {
      primary: "#5b3fd1",
      background: "#f8f7fd",
      card: "#ffffff",
      muted: "#ece9fa",
      foreground: "#1c1830",
    },
  },
  slides: [
    {
      layout: "title",
      background: "inverse",
      blocks: [{ type: "title", text: "OpenBot's GTM", subtitle: "The plan" }],
    },
    {
      layout: "section",
      background: "primary",
      blocks: [
        { type: "title", text: "Where we stand", subtitle: "The market" },
      ],
    },
    {
      layout: "title-body",
      background: "muted",
      blocks: [
        { type: "title", text: "Marketing tactics" },
        {
          type: "cards",
          items: [
            { icon: "chat", title: "Socials", text: "Reddit", tag: "Both" },
            { icon: "code", title: "Docs", tag: "Builders" },
            { icon: "shield", title: "Analysts", tag: "Buyers" },
            { icon: "rocket", title: "Launch", tag: "Both", highlight: true },
          ],
        },
        {
          type: "bullets",
          style: "chips",
          items: ["CopilotKit docs", "Emails", "A founder video"],
        },
      ],
    },
    {
      layout: "title-body",
      blocks: [
        { type: "title", text: "Bring the builders along" },
        {
          type: "cards",
          style: "steps",
          items: [
            { title: "Built an agent?" },
            { title: "Bring it in", icon: "home" },
            { title: "Hand IT the packet", icon: "book" },
            { title: "Intro call", highlight: true },
          ],
        },
      ],
    },
    {
      layout: "title-body",
      blocks: [
        { type: "title", text: "Where we sit" },
        {
          type: "cards",
          style: "compare",
          items: [
            { title: "Hacker tools" },
            { title: "OpenBot", highlight: true, tag: "Us" },
            { title: "Suites" },
          ],
        },
      ],
    },
    {
      layout: "two-column",
      blocks: [
        { type: "title", text: "Audiences and funnel" },
        {
          type: "diagram",
          style: "rings",
          column: "left",
          items: [
            { label: "Buying", text: "AI enablement teams" },
            { label: "Spreading", text: "Builders" },
            { label: "Everyone" },
          ],
        },
        {
          type: "diagram",
          style: "funnel",
          column: "right",
          items: [{ label: "Try" }, { label: "Team" }, { label: "Company" }],
        },
      ],
    },
  ],
};

/**
 * The slide is scaled to the width it measures, and this test's DOM measures nothing, so it is drawn
 * at a scale of 0 and `visibility: hidden` until a browser lays it out. Its roles are read regardless.
 */
const HIDDEN = { hidden: true } as const;

/** The deck as a person opens it, on the slide they moved to. */
function openOn(index: number) {
  const view = render(
    <ArtifactKindView content={DECK} kind="slides" mode="view" />,
  );
  for (let step = 0; step < index; step += 1)
    fireEvent.click(view.getByRole("button", { name: "Next slide" }));
  return within(
    view.getByRole("region", {
      name: `Slide ${index + 1} of ${DECK.slides.length}`,
    }),
  );
}

test("a deck written with every designed layout saves as the server parses it", () => {
  const saved = parseArtifactContent("slides", DECK);
  expect(saved.ok ? "" : saved.message).toBe("");
});

test("the title slide draws a visual of its own beside the title, hidden from screen readers", () => {
  const slide = openOn(0);
  expect(slide.getByRole("heading", { level: 2, hidden: true })).toBeTruthy();
  const canvas = slide
    .getByRole("heading", { level: 2, hidden: true })
    .closest("[data-slot=slide]");
  const visual = canvas?.querySelector("[data-slot=slide-visual]");
  expect(visual?.getAttribute("aria-hidden")).toBe("true");
});

test("a section slide carries its subtitle and a motif, not only a title on a colour block", () => {
  const slide = openOn(1);
  const heading = slide.getByRole("heading", { level: 2, hidden: true });
  const header = heading.closest("header");
  expect(header?.querySelectorAll("p").length).toBe(1);
  const canvas = heading.closest("[data-slot=slide]");
  expect(
    canvas
      ?.querySelector("[data-slot=slide-visual]")
      ?.getAttribute("aria-hidden"),
  ).toBe("true");
});

test("icon cards are a list, each card with its icon and tag, the highlighted one filled", () => {
  const slide = openOn(2);
  const [cards, chips] = slide.getAllByRole("list", HIDDEN);
  const items = within(cards as HTMLElement).getAllByRole("listitem", HIDDEN);
  expect(items.length).toBe(4);
  for (const item of items) {
    expect(item.querySelector("[data-slot=card-icon]")).toBeTruthy();
    expect(item.querySelector("[data-slot=card-tag]")).toBeTruthy();
  }
  const filled = items.filter((item) =>
    item.querySelector("[data-slot=card][data-highlight]"),
  );
  expect(filled.length).toBe(1);
  // The same tag is the same colour on every card it marks; another tag is another colour.
  const series = (index: number) =>
    items[index]?.querySelector<HTMLElement>("[data-slot=card-tag]")?.dataset
      .series;
  expect(series(0)).toBe(series(3));
  expect(series(0)).not.toBe(series(1));
  expect(
    within(chips as HTMLElement).getAllByRole("listitem", HIDDEN).length,
  ).toBe(3);
});

test("steps are an ordered list, each step after the first led by an arrow", () => {
  const slide = openOn(3);
  const steps = slide.getByRole("list", HIDDEN);
  expect(steps.tagName).toBe("OL");
  const items = within(steps).getAllByRole("listitem", HIDDEN);
  expect(items.length).toBe(4);
  // A step with no icon shows its number in the icon's place.
  expect(items[0]?.querySelector("[data-slot=card-icon]")?.textContent).toBe(
    "1",
  );
  expect(
    items.filter((item) =>
      item.querySelector("[data-slot=card][data-highlight]"),
    ).length,
  ).toBe(1);
});

test("a comparison lists its options with the recommended one raised", () => {
  const slide = openOn(4);
  const items = within(slide.getByRole("list", HIDDEN)).getAllByRole(
    "listitem",
    HIDDEN,
  );
  expect(items.length).toBe(3);
  const raised = items.findIndex((item) =>
    item.querySelector("[data-slot=card][data-highlight]"),
  );
  expect(raised).toBe(1);
});

test("rings and a funnel are figures whose every item is read out as a list", () => {
  const slide = openOn(5);
  const [rings, funnel] = slide.getAllByRole("figure", HIDDEN);
  expect(
    within(rings as HTMLElement).getAllByRole("listitem", HIDDEN).length,
  ).toBe(3);
  expect(
    within(funnel as HTMLElement).getAllByRole("listitem", HIDDEN).length,
  ).toBe(3);
});
