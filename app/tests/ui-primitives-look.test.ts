import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WEIGHTS } from "@openbot/tokens/redesign";
import { compile } from "tailwindcss";
import { badgeVariants } from "../src/components/ui/badge";
import { classes, offences, type Rule } from "./ui-look-rules";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * The primitives draw the web app's look (docs/app-guidelines.md, "The look"). Shadows say how far
 * something floats, as Linear draws them: none in the page, `shadow-xs` on a control pressed on a
 * surface, `shadow-lg` and a border on what opens beside its trigger, `shadow-2xl` and a border on
 * what sits over the app. Corners come from `--radius`: controls md, cards lg, menus and dialogs xl.
 * A button's label is semibold, and its keyboard focus a solid ring.
 */

const UI = join(import.meta.dir, "../src/components/ui");
const FILES = readdirSync(UI).filter((name) => name.endsWith(".tsx"));
const source = (file: string) => readFileSync(join(UI, file), "utf8");
const has = (file: string, name: string) =>
  classes(source(file)).includes(name);

/** Steps the rules don't name, kept where a part needs them, each with its reason. */
const ALLOWED: Partial<Record<string, Partial<Record<Rule, string[]>>>> = {
  // A 16px box: the control corner (9.6px) would make it read as a radio.
  "checkbox.tsx": { cornerStep: ["rounded-sm"] },
  // The same 16px box, drawn for a questionnaire's choices.
  "questionnaire.tsx": { cornerStep: ["rounded-sm"] },
};

describe("the primitives keep the look", () => {
  test("no primitive has a corner or a shadow of its own", () => {
    const found = FILES.flatMap((file) => {
      const all = offences(source(file));
      return (["corner", "shadow"] as const).flatMap((rule) =>
        all[rule]
          .filter((name) => !ALLOWED[file]?.[rule]?.includes(name))
          .map((name) => `${file}: ${name}`),
      );
    });
    expect(found).toEqual([]);
  });

  test("no primitive uses a corner or shadow step the rules don't name", () => {
    const found = FILES.flatMap((file) => {
      const all = offences(source(file));
      return (["cornerStep", "shadowStep"] as const).flatMap((rule) =>
        all[rule]
          .filter((name) => !ALLOWED[file]?.[rule]?.includes(name))
          .map((name) => `${file}: ${name}`),
      );
    });
    expect(found).toEqual([]);
  });

  test.each([
    "popover.tsx",
    "dropdown-menu.tsx",
    "context-menu.tsx",
    "select.tsx",
    "combobox.tsx",
    "toast.tsx",
  ])(
    "%s floats beside its trigger: shadow-lg, a border, rounded-xl",
    (file) => {
      expect(has(file, "shadow-lg")).toBe(true);
      expect(has(file, "border-border")).toBe(true);
      expect(has(file, "rounded-xl")).toBe(true);
      expect(has(file, "ring-foreground/10")).toBe(false);
    },
  );

  test("a tooltip is the design's: a flat foreground pill with 14px words and no arrow", () => {
    expect(has("tooltip.tsx", "bg-foreground")).toBe(true);
    expect(has("tooltip.tsx", "text-background")).toBe(true);
    expect(has("tooltip.tsx", "text-sm")).toBe(true);
    expect(has("tooltip.tsx", "text-xs")).toBe(false);
    expect(has("tooltip.tsx", "rounded-xl")).toBe(true);
    expect(has("tooltip.tsx", "rounded-md")).toBe(false);
    expect(has("tooltip.tsx", "shadow-lg")).toBe(false);
    expect(source("tooltip.tsx")).not.toContain("TooltipPrimitive.Arrow");
  });

  test.each(["dialog.tsx", "sheet.tsx"])(
    "%s sits over the app: shadow-2xl and a border",
    (file) => {
      expect(has(file, "shadow-2xl")).toBe(true);
      expect(has(file, "shadow-lg")).toBe(false);
    },
  );

  test("a dialog has the menu's corner", () => {
    expect(has("dialog.tsx", "rounded-xl")).toBe(true);
  });

  test.each([
    "button.tsx",
    "input.tsx",
    "textarea.tsx",
    "select.tsx",
    "input-group.tsx",
  ])("%s is a control: rounded-md, never rounded-lg", (file) => {
    expect(has(file, "rounded-md")).toBe(true);
    const lg = classes(source(file)).filter((name) =>
      /(^|:)rounded-lg$/.test(name),
    );
    expect(lg).toEqual([]);
  });

  test("a button has one corner at every size, so a split button keeps its squared sides", () => {
    const corners = classes(source("button.tsx")).filter((name) =>
      /(^|:)rounded(-|$)/.test(name),
    );
    expect(corners).toEqual(["rounded-md"]);
  });

  // The new design's variants (`bot`, `choice`) carry the design's own weight, one of its list.
  test("a button's label is semibold, or one of the new design's weights", () => {
    const weights = classes(source("button.tsx")).filter((name) =>
      /(^|:)font-(?!mono|sans|serif)/.test(name),
    );
    expect(weights[0]).toBe("font-semibold");
    const known = new Set<number>(WEIGHTS);
    for (const weight of weights.slice(1))
      expect({
        weight,
        known: known.has(Number(/^font-\[(\d+)\]$/.exec(weight)?.[1])),
      }).toEqual({
        weight,
        known: true,
      });
  });

  test("a button's keyboard focus is a solid ring in --ring, whatever the variant", () => {
    const focus = classes(source("button.tsx")).filter((name) =>
      name.startsWith("focus-visible:"),
    );
    expect(focus).toContain("focus-visible:ring-ring");
    expect(focus).toContain("focus-visible:border-ring");
    // Half strength is under the 3:1 a focus ring needs, and a variant's own color is weaker still.
    expect(
      focus.filter((name) => /:(ring|border)-(?!ring$|3$)/.test(name)),
    ).toEqual([]);
  });

  test("a pressed control on a surface is raised: shadow-xs", () => {
    const outline =
      /outline:\s*"([^"]*)"/.exec(source("button.tsx"))?.[1] ?? "";
    expect(outline.split(/\s+/)).toContain("shadow-xs");
    expect(has("switch.tsx", "shadow-xs")).toBe(true);
  });

  /*
   * A tab has the control corner on a list with the card corner, as the design draws them
   * (components/ui/tabs.tsx), in regular `muted-foreground` words. The chosen tab is flat: a `card`
   * on the list's `muted`, with no line and no shadow. A tab not chosen takes a darker fill under
   * the pointer. Focus is the button's solid ring.
   */
  test("a row of tabs has the control corners, its chosen tab flat, its focus the solid ring", () => {
    const all = classes(source("tabs.tsx"));
    expect(all).toContain("rounded-lg");
    expect(all).toContain("rounded-md");
    expect(all).not.toContain("rounded-full");
    expect(all).toContain("data-active:bg-card");
    expect(all).toContain("text-muted-foreground");
    expect(all).toContain("font-normal");
    expect(all.filter((name) => /(^|:)shadow-/.test(name))).toEqual([]);
    expect(all).not.toContain("data-active:border-border");
    expect(all.some((name) => name.includes("hover:not-data-active:bg-"))).toBe(
      true,
    );
    expect(all).toContain("focus-visible:ring-ring");
    expect(all.filter((name) => /(^|:)ring-ring\/\d+$/.test(name))).toEqual([]);
  });

  /*
   * A table's header is a strip of `muted` with no line under it, its headings labels: `text-xs`,
   * regular, `muted-foreground` (components/ui/table.tsx). A heading that sorts is its words and an
   * arrow, with no fill: under the pointer they turn `foreground`. Focus is the button's solid ring.
   */
  test("a table's header is a muted strip, its headings regular xs labels", () => {
    const all = classes(source("table.tsx"));
    expect(all).toContain("bg-muted");
    expect(all.filter((name) => /(^|:)shadow-/.test(name))).toEqual([]);
    expect(all).toContain("[&_tr]:hover:bg-transparent");
    expect(all).toContain("text-xs");
    expect(all).toContain("font-normal");
    expect(all).not.toContain("font-medium");
    expect(all).toContain("text-muted-foreground");
  });

  test("a table's sorting heading has no fill, and the solid focus ring", () => {
    const sort =
      /function TableSortButton[\s\S]*?className=\{cn\(\s*"([^"]*)"/.exec(
        source("table.tsx"),
      )?.[1] ?? "";
    const all = sort.split(/\s+/);
    expect(all).toContain("hover:text-foreground");
    expect(all.filter((name) => /(^|:)bg-/.test(name))).toEqual([]);
    expect(all).toContain("focus-visible:border-ring");
    expect(all).toContain("focus-visible:ring-3");
    expect(all).toContain("focus-visible:ring-ring");
    expect(all.filter((name) => /(^|:)ring-ring\/\d+$/.test(name))).toEqual([]);
  });

  /*
   * A row that opens something, a link or a button, takes `muted` under the pointer, as the design's
   * card does; a row that only shows something doesn't (components/ui/item.tsx). Focus is the
   * button's solid ring.
   */
  test("a row that opens something lights under the pointer, its focus the solid ring", () => {
    const all = classes(source("item.tsx"));
    expect(all).toContain("[a,button]:hover:bg-muted");
    expect(all.filter((name) => /^hover:bg-/.test(name))).toEqual([]);
    expect(all).toContain("focus-visible:border-ring");
    expect(all).toContain("focus-visible:ring-3");
    expect(all).toContain("focus-visible:ring-ring");
    expect(all.filter((name) => /(^|:)ring-ring\/\d+$/.test(name))).toEqual([]);
  });

  /*
   * The switch, a chat bubble that is a link or a button, a questionnaire's choice and field, and a
   * toast take the button's solid focus ring; an invalid switch or field keeps its `destructive`
   * edge with no halo laid over the ring.
   */
  test.each(["switch.tsx", "bubble.tsx", "questionnaire.tsx", "toast.tsx"])(
    "%s draws the solid focus ring, never the faded one or a halo",
    (file) => {
      const all = classes(source(file));
      expect(all.some((name) => name.endsWith("focus-visible:ring-ring"))).toBe(
        true,
      );
      expect(
        all.filter((name) => /(^|:)ring-(ring|destructive)\/\d+$/.test(name)),
      ).toEqual([]);
    },
  );

  /*
   * A toast is the design's notification: a popover card with its status on the icon's tile, as an
   * alert's (components/ui/toast.tsx), and its one action the main button.
   */
  test("a toast carries its status on the icon's tile, and its action is the main button", () => {
    const text = source("toast.tsx");
    const all = classes(text);
    for (const tone of ["success", "warning", "destructive"])
      expect(all).toContain(`bg-${tone}/10`);
    expect(all).toContain("size-8");
    expect(text).not.toContain('variant="outline"');
  });

  test("a sidebar row keeps shadcn's sizes, and a page's menu has its own beside them", () => {
    const sizes = /size:\s*\{([^}]*)\}/.exec(source("sidebar.tsx"))?.[1] ?? "";
    expect(sizes).toContain('default: "h-8 text-sm"');
    expect(sizes).toContain('sm: "h-7 text-xs"');
    expect(sizes).toContain('lg: "h-12 text-sm');
    expect(sizes).toContain('page: "h-9 text-sm"');
  });

  /*
   * A radio is shadcn's, drawn as the checkbox beside it is (components/ui/radio-group.tsx): an
   * edge that can be seen, a ring with a dot when chosen, red when invalid as the design draws it,
   * and the button's solid focus ring.
   */
  test("a radio's edge can be seen: muted-foreground, never a field's faint input", () => {
    expect(has("radio-group.tsx", "border-muted-foreground")).toBe(true);
    expect(has("radio-group.tsx", "border-input")).toBe(false);
  });

  test("a chosen radio is a ring in primary with a dot, never a filled disc", () => {
    const all = classes(source("radio-group.tsx"));
    expect(all).toContain("data-checked:border-primary");
    expect(all.filter((name) => name.startsWith("data-checked:bg-"))).toEqual(
      [],
    );
    // The dot.
    expect(all).toContain("bg-primary");
  });

  test("an invalid radio is red, chosen or not", () => {
    const all = classes(source("radio-group.tsx"));
    expect(all).toContain("aria-invalid:border-destructive");
    expect(all).toContain("aria-invalid:bg-destructive/10");
    expect(all).toContain("aria-invalid:data-checked:border-destructive");
    expect(all).toContain("group-aria-invalid/radio:bg-destructive");
    expect(all).not.toContain("aria-invalid:aria-checked:border-primary");
  });

  test("a radio's keyboard focus is a solid ring in --ring, chosen or not", () => {
    const all = classes(source("radio-group.tsx"));
    expect(all).toContain("focus-visible:border-ring");
    expect(all).toContain("focus-visible:ring-3");
    expect(all).toContain("focus-visible:ring-ring");
    // A chosen radio's `primary` edge would otherwise win over the focus edge; an invalid one keeps
    // its `destructive` edge under the ring.
    expect(all).toContain(
      "data-checked:not-aria-invalid:focus-visible:border-ring",
    );
    // No faded ring, and no invalid halo laid over it.
    expect(
      all.filter((name) => /(^|:)ring-(ring|destructive)\/\d+$/.test(name)),
    ).toEqual([]);
  });

  /*
   * The checkbox (components/ui/checkbox.tsx): a dash when partly ticked, the button's solid focus
   * ring, and red when invalid as the design draws it: a tint when empty, filled with `destructive`
   * when ticked. Under the pointer an empty box or radio darkens its edge; a ticked or chosen one
   * eases to `primary/80`, an invalid one stays as it is. Both are flat.
   */
  test("a partly ticked checkbox is filled, with a dash for the tick", () => {
    const all = classes(source("checkbox.tsx"));
    expect(all).toContain("data-indeterminate:bg-primary");
    expect(all).toContain("group-data-indeterminate/checkbox:hidden");
    expect(all).toContain("group-data-indeterminate/checkbox:block");
  });

  test("a checkbox's keyboard focus is the solid ring, and an invalid box is red", () => {
    const all = classes(source("checkbox.tsx"));
    expect(all).toContain("focus-visible:ring-ring");
    expect(all).toContain(
      "data-checked:not-aria-invalid:focus-visible:border-ring",
    );
    expect(all).toContain("aria-invalid:bg-destructive/10");
    expect(all).toContain("aria-invalid:data-checked:bg-destructive");
    expect(all).toContain("aria-invalid:data-indeterminate:bg-destructive");
    expect(
      all.filter((name) => /(^|:)ring-(ring|destructive)\/\d+$/.test(name)),
    ).toEqual([]);
  });

  test.each(["checkbox.tsx", "radio-group.tsx"])(
    "%s answers the pointer and stays flat",
    (file) => {
      const all = classes(source(file));
      expect(all).toContain(
        "data-unchecked:hover:not-data-disabled:not-aria-invalid:border-foreground",
      );
      expect(all).toContain(
        "data-checked:hover:not-data-disabled:not-aria-invalid:border-primary/80",
      );
      expect(all.filter((name) => /(^|:)shadow-/.test(name))).toEqual([]);
    },
  );

  /*
   * A badge is shadcn's, a pill in shadcn's one size (components/ui/badge.tsx), in regular words.
   * A status is its color's words on its 10% tint, as the design's kit draws it; the contrast test
   * holds those words at 4.5:1. A chip is the same badge rendered as a link or a button.
   */
  test("a badge is a pill in one size", () => {
    const all = classes(source("badge.tsx"));
    expect(all).toContain("rounded-full");
    expect(all).toContain("h-5");
    expect(all).toContain("text-xs");
    expect(all.filter((name) => /^(h|text)-(\d|sm|base)/.test(name))).toEqual([
      "h-5",
    ]);
  });

  test("a status badge is its color's words on its tint, with no dot", () => {
    const all = classes(source("badge.tsx"));
    for (const tone of ["success", "warning", "destructive", "in-progress"]) {
      expect(all).toContain(`bg-${tone}/10`);
      expect(all).toContain(`text-${tone}`);
      expect(all).toContain(`[a,button]:hover:bg-${tone}/12`);
    }
    expect(all.filter((name) => name.startsWith("before:"))).toEqual([]);
    expect(all).toContain("font-normal");
    expect(all).not.toContain("font-medium");
  });

  test("a badge changes under the pointer only as a chip, with the solid focus ring", () => {
    const all = classes(source("badge.tsx"));
    expect(
      all.filter(
        (name) =>
          name.includes("hover:") && !name.startsWith("[a,button]:hover:"),
      ),
    ).toEqual([]);
    expect(all).toContain("focus-visible:border-ring");
    expect(all).toContain("focus-visible:ring-3");
    expect(all).toContain("focus-visible:ring-ring");
    expect(
      all.filter((name) => /(^|:)ring-(ring|destructive)\/\d+$/.test(name)),
    ).toEqual([]);
  });

  test("a badge transitions only its state styles and respects reduced motion", async () => {
    const compiler = await compile("@tailwind utilities;");
    const css = compiler.build(badgeVariants().split(/\s+/));

    expect(
      [...css.matchAll(/transition-property:\s*([^;]+);/g)].map((match) =>
        match[1].split(",").map((property) => property.trim()),
      ),
    ).toEqual([
      ["color", "background-color", "border-color", "box-shadow", "opacity"],
      ["none"],
    ]);
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^{}]*\{\s*transition-property: none;/,
    );
  });

  /*
   * An alert is shadcn's, standing in the page (components/ui/alert.tsx): a card's corner and
   * hairline, no shadow. A status is a tint, with its color on the icon and its tile; the words
   * are `foreground` (tokens/tests/contrast.test.ts).
   */
  test("an alert sits in the page: a card's corner and hairline, no shadow", () => {
    const all = classes(source("alert.tsx"));
    expect(all).toContain("rounded-lg");
    expect(all).toContain("border-border");
    expect(all.filter((name) => /(^|:)shadow-/.test(name))).toEqual([]);
  });

  test("an alert's status is a tint and an icon, with foreground words", () => {
    const all = classes(source("alert.tsx"));
    for (const tone of ["destructive", "success", "warning"]) {
      expect(all).toContain(`bg-${tone}/10`);
      expect(all).toContain(`[&>svg]:text-${tone}`);
      expect(all).not.toContain(`text-${tone}`);
    }
    expect(all).toContain("*:data-[slot=alert-description]:text-foreground");
  });

  test("the page's panel is flat, with the card's corner", () => {
    const inset = classes(source("sidebar.tsx")).filter((name) =>
      name.includes("peer-data-[variant=inset]:"),
    );
    expect(inset).toContain("md:peer-data-[variant=inset]:rounded-lg");
    expect(inset).toContain("md:peer-data-[variant=inset]:border");
    expect(inset.filter((name) => name.includes(":shadow-"))).toEqual([]);
  });

  /*
   * One exception, agreed with David on 2026-12-10 (docs/design-system.md, "Status fills"): a
   * destructive or warning fill is 20% in dark, 25% under the pointer, as shadcn's dark fills are.
   * At 10% over the dark blue-gray surfaces a red came out gray, and no red whose words still read
   * could fix that alone. Only the fill's strength: never another color, never a screen. A menu's
   * destructive row fills with `alert`, which is `destructive` outside the new design.
   */
  const STATUS_FILL_IN_DARK = /^bg-(?:destructive|warning|alert)\/(?:20|25)$/;

  test("no primitive overrides a color in dark: the token carries both", () => {
    const found = FILES.flatMap((file) =>
      offences(source(file))
        .darkColor.filter(
          (name) => !STATUS_FILL_IN_DARK.test(name.split(":").at(-1) ?? ""),
        )
        .map((name) => `${file}: ${name}`),
    );
    expect(found).toEqual([]);
  });

  test.each(["input.tsx", "textarea.tsx", "select.tsx", "input-group.tsx"])(
    "%s stays a visible field in both themes: border-input on a surface",
    (file) => {
      expect(has(file, "border-input")).toBe(true);
      expect(has(file, "bg-card")).toBe(true);
    },
  );

  /*
   * Keyboard focus is a solid ring in `ring`, drawn outside the control (docs/design-system.md,
   * Primitives). shadcn's half-strength `ring-ring/50` is under the 3:1 a focus ring needs, and an
   * invalid field's `ring-destructive/20` halo hid the focus ring of the field that needed it most.
   */
  const FIELDS = [
    "input.tsx",
    "textarea.tsx",
    "select.tsx",
    "input-group.tsx",
    "combobox.tsx",
  ];

  test.each(FIELDS)(
    "%s: keyboard focus is a solid ring in --ring, 4px in all",
    (file) => {
      const focus = classes(source(file)).filter((name) =>
        /(^|:)focus-(visible|within):|:focus-visible\]:/.test(name),
      );
      expect(focus.some((name) => name.endsWith(":ring-ring"))).toBe(true);
      expect(focus.some((name) => name.endsWith(":ring-3"))).toBe(true);
      expect(focus.some((name) => name.endsWith(":border-ring"))).toBe(true);
    },
  );

  test.each(FIELDS)(
    "%s: no faded focus ring, and no halo that hides it",
    (file) => {
      const faded = classes(source(file)).filter((name) =>
        /(^|:)ring-(ring|destructive)\/\d+$/.test(name),
      );
      expect(faded).toEqual([]);
    },
  );

  // The UI kit draws an invalid field on its own surface, marked by its edge and the message under
  // it: no fill.
  test.each(FIELDS)(
    "%s: an invalid field has a destructive edge and no fill",
    (file) => {
      const invalid = classes(source(file)).filter((name) =>
        name.includes("invalid"),
      );
      expect(invalid.some((name) => name.endsWith(":border-destructive"))).toBe(
        true,
      );
      expect(invalid.filter((name) => /:bg-destructive/.test(name))).toEqual(
        [],
      );
    },
  );

  test("a field inside a combobox has a control's corner", () => {
    const chips = /function ComboboxChips[\s\S]*?cn\(\s*"([^"]*)"/.exec(
      source("combobox.tsx"),
    )?.[1];
    expect(chips?.split(/\s+/)).toContain("rounded-md");
    expect(chips?.split(/\s+/)).not.toContain("rounded-lg");
  });
});
