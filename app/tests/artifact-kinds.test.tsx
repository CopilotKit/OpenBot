import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  mergeThemes,
  themeVariables,
} from "@/components/artifacts/kinds/theme";
import {
  BarChartCard,
  LineChartCard,
  PieChartCard,
} from "@/components/gallery/charts";
import { Badge } from "@/components/gallery/frame";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Every colour a drawing sets inline: backgrounds, fills and strokes. */
function inlineColours(container: HTMLElement): string[] {
  const colours: string[] = [];
  for (const element of container.querySelectorAll<HTMLElement | SVGElement>(
    "*",
  )) {
    const background = (element as HTMLElement).style?.background;
    if (background) colours.push(background);
    for (const name of ["fill", "stroke"]) {
      const value = element.getAttribute(name);
      if (value && value !== "none") colours.push(value);
    }
  }
  return colours;
}

/*
 * The gallery's charts drew their series in six hex colours of their own (indigo, emerald, amber…),
 * so a chart in an artifact ignored a skin, a customer's theme and a person's restyling, and its
 * green and amber read as success and warning. Artifacts draw with these charts' palette, so it is
 * the scheme's chart tokens now.
 */
test("gallery charts draw every series in the scheme's chart tokens", () => {
  const points = [
    { label: "Sales", value: 120 },
    { label: "Support", value: 45 },
    { label: "Ops", value: 30 },
  ];
  const views = [
    render(<BarChartCard basis="given" points={points} title="Bars" />),
    render(<PieChartCard basis="given" points={points} title="Donut" />),
    render(
      <LineChartCard
        basis="given"
        labels={["W1", "W2"]}
        series={[
          { name: "A", values: [1, 2] },
          { name: "B", values: [2, 3] },
        ]}
        title="Lines"
      />,
    ),
  ];
  const colours = views.flatMap((view) => inlineColours(view.container));
  expect(colours.length).toBeGreaterThan(6);
  for (const colour of colours)
    expect(colour).toMatch(/^var\(--chart-[1-5]\)$/);
});

/* A refusal badge was red from Tailwind's palette with a dark: override of its own. */
test("a negative badge is the destructive token, one class for both themes", () => {
  const { container } = render(<Badge tone="negative">Refused</Badge>);
  const badge = container.querySelector("span");
  expect(badge?.className).toContain("bg-destructive/10");
  expect(badge?.className).toContain("text-destructive");
  expect(badge?.className).not.toMatch(/red-|dark:/);
});

test("a person's theme sets the scheme's own properties, dark over light, and the text on them", () => {
  const theme = mergeThemes(
    { colors: { primary: "#0b5fff" }, radius: 0.25 },
    {
      colors: { chart: ["#111111", "#222222"] },
      dark: { primary: "#6ea8ff" },
      fontFamily: "Georgia, serif",
    },
  );
  expect(themeVariables(theme, false)).toEqual({
    "--primary": "#0b5fff",
    "--ring": "#0b5fff",
    "--sidebar-primary": "#0b5fff",
    // White reads on that blue (5.2:1): OpenBot's own text on the brand colour, kept.
    "--primary-foreground": "oklch(1 0 0)",
    "--sidebar-primary-foreground": "oklch(1 0 0)",
    // That blue reads on OpenBot's light surfaces already, so drawn as ink it is kept as it is.
    "--artifact-primary-ink": "#0b5fff",
    "--chart-1": "#111111",
    "--chart-2": "#222222",
    "--radius": "0.25rem",
    "--artifact-heading-font": "Georgia, serif",
  });
  expect(themeVariables(theme, true)["--primary"]).toBe("#6ea8ff");
  expect(themeVariables(undefined, true)).toEqual({});
});
