# The design system

How the web app's design system is built, and the rules for changing it. Read this before you:

- change a color, a radius, a font or any other token (`tokens/`, `app/src/theme.css`,
  `app/src/styles.css`);
- change, add or replace a primitive in `app/src/components/ui`;
- add a font, an icon set or a picture the interface is drawn with;
- build a screen from a design made in Figma or anywhere else outside the code.

It is for people and for coding agents alike. It is strict: a change that breaks one of the rules
below is not merged, however good it looks.

To draw a screen with the system, without changing it, read
[app-guidelines.md](app-guidelines.md) for the color scheme and
[the look](app-guidelines.md#the-look), and the `openbot-screen-layout` skill for the layout. This
page doesn't repeat them: they say what the system looks like today, and this page says what must
stay true when it changes.

## What it is built on

Three things hold the rest up. Every rule further down follows from one of them.

### 1. It is shadcn, and stays compatible with shadcn

The tokens are [shadcn](https://ui.shadcn.com)'s theme variables and the primitives began as
shadcn's components, on [Base UI](https://base-ui.com). The primitives are ours to change. Being
compatible means two things stay true, and a change is checked against both:

1. **A stock shadcn component fits in.** Copy a component from shadcn's registry into
   `components/ui`, in its Base UI flavor, and it takes our colors, corners and type from the
   tokens as it is. The edits it may need are its corner and shadow steps, to the ones
   [the look](app-guidelines.md#the-look) names, and its focus ring, made solid (see
   [Primitives](#primitives)). If it needs more than that, the system has drifted.
2. **A stock shadcn theme restyles everything.** Set only shadcn's standard variables
   (`--background`, `--primary`, `--radius` and the rest) and the whole app follows: every
   primitive, every screen, light and dark.

A customer's theme and every skin rely on the second. A change that makes either one false is a
change of design system, not a change to this one.

### 2. Surfaces come in levels

A screen is a few surfaces, one on another. Each level has its token, and the tokens are ordered:

| Level | Token | What it is | Edge and shadow |
| --- | --- | --- | --- |
| Window | `window` | What the sidebar and the page lie on, with its dots: the window's edges around the two, which meet with a line between them and no window in it. The darkest in light; in dark lifted above the slabs, as the design draws it. | None |
| Frame | `sidebar` | The sidebar's slab: the strip, and the row of the window's buttons. | None |
| Panel | `background` | What the page sits in. | None |
| Card | `card` | A group on the panel: a form, a table, one thing such as a Bot's tile. The lightest. | A hairline border, no shadow |
| Beside | `popover` | What opens beside what opened it: menus, selects, popovers. | A border and `shadow-lg` |
| Over | `popover` | What sits over the app: dialogs, sheets, the command menu. | A border and `shadow-2xl` |

On a surface, a fill marks a part of it: `secondary` and `muted` for a button, a badge, a tile or a
table's header, `accent` for the highlighted row of a menu. Each surface and fill has a
`-foreground` for the text on it. Every line is `border`, one opaque gray, the design's
`Lines/border` (#E7E7E8 in light, #2B323A in dark): a line between things, a field's edge and the
sidebar's lines are the same value. It is about 1.24:1 on a card and fainter on a gray fill, so a
line never carries a control on its own.

- **Choose the level by what the thing is,** never by the shade you want. A form is a card. A
  list of rows sits on the panel, split by lines, with no card. If a card looks wrong where you
  put it, the layout is wrong, not the token.
- **In the page, the level is the color. Above it, the level is the shadow.** Nothing in the page
  has a shadow, and a shadow never decorates: it says how far something floats.
- **Neighbors never match.** The frame is darker than the panel and the panel darker than a card,
  in light and in dark. The window is below all three in light and above them in dark. In dark, a fill on a card is lighter than the card, so a button never reads
  as a hole. A menu's highlight differs from the menu and from the panel.
- **No level in between.** A surface that needs a shade or a shadow the levels don't have is a
  change to the system (below), not a `bg-card/80`, a `color-mix()` or a `shadow-md` in a screen.

[`app/tests/design-tokens.test.ts`](../app/tests/design-tokens.test.ts) holds the order of the
colors, and [`app/tests/ui-look-guard.test.ts`](../app/tests/ui-look-guard.test.ts) the shadows.

### 3. Light and dark, always both

Every token has a light and a dark value, so anything drawn with tokens has both modes.

- **A design with no dark version is not ready to build.** Don't ship the light half and keep "the
  old dark" under it: the two halves stop matching on the first screen.
- **A value set for light is set for dark,** in the scheme and in every skin
  ([`app/tests/skins.test.ts`](../app/tests/skins.test.ts)).
- **Write the class once.** A screen has no `dark:` override of a color. If the token's dark value
  is wrong, fix the token.
- **Look at both** before you ask for a review, every state included: hover, focus, pressed,
  disabled, invalid, empty and loading. Text on a fill is the place dark mode breaks first.

## Tokens

The colors and the rules for using them are in
[app-guidelines.md](app-guidelines.md#one-color-scheme-used-sparingly): only the scheme's tokens,
changed in `tokens/src/scheme.ts` and written out with `bun run tokens:generate`. On top of that:

- **The token set is shadcn's.** The color pairs, the chart and sidebar sets and `--radius`, plus
  our `success`, `warning`, `in-progress`, the empty-state pattern's color and the window's
  (`window`, `window-foreground`). A new token needs agreeing first, a light and a dark value, and
  one meaning.
- **No token for a component or for a state.** Not `--color-primary-hover`, not
  `--spacing-menu-item-x`, not `--radius-card`. A stock shadcn theme doesn't set them, so they stay
  at our values while everything else changes, and the theme is broken. A state is made from the
  tokens there are, as shadcn does it: hover is `hover:bg-primary/80` or `hover:bg-muted`, disabled
  is `disabled:opacity-50`, focus is a solid ring in `ring` (see [Primitives](#primitives)),
  invalid is `destructive`.
- **A token is a token wherever it is declared.** `:root`, `.dark`, `@theme` or a component's own
  stylesheet: the rules above hold for all of them. The test reads only `:root` and `.dark`; the
  rule is wider than the test.
- **The shared scales keep their meaning.** `rounded-lg`, `text-sm`, `p-4` and `shadow-lg` mean
  what they mean in Tailwind and shadcn. Corners all come from the one `--radius`: to make the app
  rounder or sharper, change that one value, as the look did. Don't set `--radius-lg` and its
  neighbors to pixel values of your own. The type scale and the spacing grid are Tailwind's own,
  and are not redefined to match a design.
- **Names are a contract.** A customer's theme sets tokens by name. A token is never renamed or
  removed; change its value.

## Primitives

`app/src/components/ui` holds the primitives. Screens are built from them.

- **Use one before you add one, add one before you build one.** First a primitive we have. Then
  shadcn's, copied from its registry and brought to the look's corner and shadow steps. Build your
  own only when neither fits, from the same tokens, with shadcn's conventions: `cva` variants, a
  `data-slot` on each part, `cn` for the classes. Check shadcn first: badge, radio group, kbd and
  the like are already there.
- **A variant or a size keeps its meaning.** `default`, `secondary`, `outline`, `ghost`,
  `destructive` and `link`, and `xs`, `sm`, `default` and `lg`, measure as they do today and as a
  shadcn user expects, and keep their colors and corners. Moving `sm` by 4px, or making every
  button a pill, redraws every screen at once. A new look is a new variant, agreed first. A size
  of our own goes beside shadcn's, never in place of one: `SidebarMenuButton`'s `page` (36px) is
  for a page's own menu, Settings and Admin, and the rows of the app's sidebar panels are as tall,
  while `default` keeps shadcn's 32px.
- **A button's label is semibold,** and its keyboard focus is every control's solid ring (below),
  the same on every variant. Its corner is a control's, `rounded-md`, from `--radius`.
- **One system.** No second kit beside the first, no "legacy" mode, no variant that switches
  between two looks. A skin keeps its own layout and wears the scheme's colors: it sets none of
  them under `:root[data-skin]`, and each color role of its own reads the scheme's token that means
  the same (`--opendots-label: var(--muted-foreground)`). A state it draws is made from those
  tokens, as any state is: a hover is half the fill it leads to
  (`color-mix(in oklab, var(--secondary) 50%, transparent)`). If a change needs a switch to keep old
  screens as they were, it is the wrong change.
- **Every state, both modes.** A primitive is done when rest, hover, focus, pressed, disabled and
  invalid are all drawn, in light and in dark, and the keyboard reaches it.
- **Keyboard focus is a solid ring in `ring`, drawn outside the control.** The edge turns `ring`
  and 3px more are drawn outside it, 4px in all: `focus-visible:border-ring focus-visible:ring-3
  focus-visible:ring-ring`, or the same on `has-[…:focus-visible]` where a field is a group.
  Outside, the ring is read against what the control stands on, which
  `tokens/tests/contrast.test.ts` holds at 3:1; shadcn's half-strength `ring-ring/50` is 1.75:1 on
  the page in light. No state fades the ring or gives it another color: an invalid field keeps its
  `destructive` edge and gets the same ring. A primitive that still draws the half ring moves to
  this one in a pull request of its own.

### Status fills

A destructive or warning fill, the tint under an alert, a destructive button, a destructive menu
item, an invalid field and a toast's status tile, is the status's color at **10% in light and 20% in
dark** (25% under the pointer in dark, where light goes to 20%). It is the one color a primitive
sets under `dark:`, and only its strength: `dark:bg-destructive/20`, `dark:bg-warning/20`. Agreed
with David on 2026-12-10.

- **Why.** At 10% over the dark blue-gray surfaces, the surface's blue wins: a red came out a violet
  gray and a warning a flat gray-brown, so every delete confirmation and destructive card lost its
  red in dark. No red whose words still read at 4.5:1 is saturated enough to show through 10%.
  shadcn draws its dark fills at 20% for the same reason (`dark:bg-destructive/20` on its badge and
  button).
- **The dark `destructive` is a red, not a pink:** as saturated as a red can be while its words read
  at 4.5:1 on the page, a card, a badge's tint over a muted row and a button's 25% fill.
- **A badge keeps 10% in dark.** Its color is its words, and at 20% they fall under 4.5:1 on a muted
  row.
- **A screen doesn't do this.** Use `Alert` or `Badge`. Where neither fits whole (a banner across a
  panel, a row in a list, a line of a diff, a pill in a table), take the tint from
  [`components/ui/status-tint.ts`](../app/src/components/ui/status-tint.ts): `statusFill` (the
  alert's, 10% and 20%), `statusWash` (a marked row, 5% and 10%) or `statusInk` (the badge's words
  on its 10%). Never write `bg-destructive/10` or its `dark:` strength in a screen. OpenBot Mobile
  has the same in `mobile/src/components/status-tint.ts`, and OpenBot Desktop sets each tint's dark
  strength in its stylesheet's dark block.

[`tokens/tests/status-fill.test.ts`](../tokens/tests/status-fill.test.ts) holds each fill's hue
within 30° of its color and at least as colorful as light's, with its words at 4.5:1;
[`app/tests/status-fill-paint.test.tsx`](../app/tests/status-fill-paint.test.tsx) measures the same on
what Chrome and WebKit paint, a screen's notice in `statusFill` included;
[`app/tests/status-tint-guard.test.ts`](../app/tests/status-tint-guard.test.ts) fails when a screen
in the web app or OpenBot Mobile writes a status tint by hand, or OpenBot Desktop's stylesheet tints
without a dark strength.

## The rest of the look

[The look](app-guidelines.md#the-look) names the type, the corners, the shadows, the sizes and the
icons a screen draws with. What it leaves to this page:

- **No pixel value copied from a design** (`w-[91px]`, `h-[43px]`). Use the nearest step of the
  scale, never a smaller one. A look changes how things are drawn. A change of size is a change to
  a scale, for every screen at once, agreed first.
- **One typeface and one icon set, in every app.** Figtree and Hugeicons' free set today, in the
  web app, OpenBot Desktop and the extension. Changing either is a change for all three at once,
  agreed first. It never lands in one app. Figtree covers Latin only: Cyrillic, Greek and other
  scripts are drawn in the system's face, and nothing loads a second face for them. The one
  exception is the sidebar strip's five section icons (Conversations, Bots, Routines, Skills and
  Apps): the design's own drawings, an outline and a filled face for the open section, in
  `components/icons/strip.tsx`. No other icon joins them. The strip's other sections (Memory,
  Artifacts) keep the set's glyphs, filled the same way while open, with their marks cut out of
  the fill.
- **Draw with tokens, not with pictures.** A picture has one set of colors: it can't follow dark
  mode, a skin or a customer's theme. Draw interface parts in CSS or as an SVG that takes
  `currentColor`. A picture that is content, such as a screenshot or a photo, is a dependency like
  any other: agree it first, and say what it weighs.
- **Animate in code, not in video.** An animation is CSS, SVG or a canvas, drawn with the tokens,
  so it follows light and dark, a skin and a customer's theme laid over ours. A video, a GIF or an
  animation exported from a design tool has its colors baked in: it shows one look whatever the
  theme says, and it weighs megabytes where code weighs kilobytes. This holds everywhere,
  onboarding and empty states included. If a design hands you a video of an animation, build the
  animation.
- **Check contrast before you choose a color,** in light and in dark: 4.5:1 for text, 3:1 for the
  edge of a control that has no other cue, such as a checkbox or a radio, and for the focus ring. A
  line (`border`, `input`) is about 1.24:1 against a card in light and 1.38:1 in dark, so such an
  edge, and a mark like the scrollbar's thumb, is `muted-foreground`, never a line. A status color
  is used for words only where it holds 4.5:1 on its own 10% tint over every surface, as a badge's
  words do (`tokens/tests/contrast.test.ts`). A color that fails as text is not rescued with a
  second token for "the same color, as text": the words go in `foreground` and the color goes on a
  mark, as an alert or a toast carries it on its icon's tile.
- **Motion stops when less motion is asked for.** An animation in code can stand still. Don't
  swap in a picture of one frame.

## Building from a design

A design in Figma is a proposal. The tokens and primitives in the code are the system.

1. **Map it first.** For each part of the design, name the primitive, the variant and the tokens
   that draw it.
2. **List what doesn't map:** a color the scheme lacks, a corner off the scale, a component we
   don't have, a state the design didn't draw, a missing dark version.
3. **Raise that list before you build.** Each item ends one of three ways: the design moves to
   what the system has, the system changes for every screen in a pull request of its own, or the
   item is dropped.

Don't close the gap yourself by adding a token, a one-off class or a copy of a primitive. Don't
bring a design's variables in as tokens. "Match the design exactly" is never a reason to break a
rule here.

If you are a coding agent and a task asks for something this page rules out, stop and say which
rule it breaks. Don't do it quietly, and don't work around it.

## Changing the system

A change to a token or a primitive changes every screen, so it lands differently from a screen.

- **Agree it first.** Say what changes and why, before the pull request.
- **In a pull request of its own.** No screen work in it, and one concern: the scheme, or one
  primitive, or the icons. A change too big to review is not merged.
- **Show it.** Each primitive it touches, in light and in dark, and under each skin. Say in the
  pull request what you looked at.
- **Fix the change, never the test.** The tests below are the rules. If one fails, the change is
  wrong. A test changes only when the rule it holds was changed, and that was agreed first.
- **The lists only get shorter.** Some tests keep a list of files that broke a rule before it was
  written. Take a file off when you clean it up. Never add one.
- **A new dependency is a decision of its own:** a font, an icon set, a component library.

| Test | Holds |
| --- | --- |
| [`tokens/tests/generated.test.ts`](../tokens/tests/generated.test.ts) | Every app's copy of the scheme is what the scheme writes. |
| [`app/tests/design-tokens.test.ts`](../app/tests/design-tokens.test.ts) | The surface levels keep their order, and `theme.css` declares only shadcn's tokens and ours. |
| [`app/tests/color-scheme.test.ts`](../app/tests/color-scheme.test.ts) | No class from Tailwind's palette in a screen. |
| [`app/tests/ui-look-guard.test.ts`](../app/tests/ui-look-guard.test.ts) | No corner, shadow, text size, `dark:` color or hand-drawn card of a screen's own. |
| [`app/tests/ui-primitives-look.test.ts`](../app/tests/ui-primitives-look.test.ts) | Every primitive keeps the look's corner and shadow steps, a copied shadcn one included. |
| [`app/tests/ui-look-theme.test.ts`](../app/tests/ui-look-theme.test.ts) | The one radius, the icons' line, and every line in one opaque gray. |
| [`app/tests/icon-set.test.ts`](../app/tests/icon-set.test.ts) | One icon set in the web app, the extension and OpenBot Desktop, taken from its module, and the strip's five drawings the only glyphs beside it. |
| [`tokens/tests/slate.test.ts`](../tokens/tests/slate.test.ts) | The grays are one family, in light and in dark. |
| [`tokens/tests/contrast.test.ts`](../tokens/tests/contrast.test.ts) | Text reads on the surfaces it is set on (4.5:1) and the focus ring shows (3:1), in light and in dark. |
| [`app/tests/skins.test.ts`](../app/tests/skins.test.ts) | A skin sets every light token for dark too, sets none of the scheme's colors and no radius of its own, and draws each state apart from, and stronger than, the one before. |
| [`app/tests/checkbox-contrast.test.tsx`](../app/tests/checkbox-contrast.test.tsx) | A checkbox's edge can be seen. |
| [`tokens/tests/status-fill.test.ts`](../tokens/tests/status-fill.test.ts), [`app/tests/status-fill-paint.test.tsx`](../app/tests/status-fill-paint.test.tsx) | A destructive or warning fill reads as its color in light and dark, and its words read on it ([Status fills](#status-fills)). |
| [`app/tests/status-tint-guard.test.ts`](../app/tests/status-tint-guard.test.ts) | No screen draws a destructive or warning tint of its own, in the web app, OpenBot Mobile or OpenBot Desktop. |

## Before you ask for a review

- [ ] Would a stock shadcn theme still restyle everything you touched?
- [ ] Would a stock shadcn component still look right beside it?
- [ ] Is every surface the level it should be?
- [ ] Did you look at it in light and in dark, every state, and under a skin?
- [ ] No new token, no color value, no pixel value, no `dark:` color in a screen?
- [ ] No picture or video standing in for something code can draw or animate?
- [ ] No variant or size changed its meaning?
- [ ] No test edited to pass, and no list of exceptions made longer?
- [ ] Is a change to the system in its own pull request, agreed beforehand?
