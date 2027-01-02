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

## The new design, and the one it replaces

OpenBot 1.5 brings a new design: the 16 Bot finishes, a 3px corner on every row and control, the
glass message box, and its own surfaces, type and weights. It is the system from now on, and every
rule on this page is written for it.

Until 1.5 ships, the server offers it to its test group only (the `redesign` switch, `Deployment.redesign`).
The page carries `data-redesign` on `<html>` when it is on, and the new design's values apply
under that attribute only ([`app/src/redesign.css`](../app/src/redesign.css), written from
[`tokens/src/redesign.ts`](../tokens/src/redesign.ts) and
[`tokens/src/finishes.ts`](../tokens/src/finishes.ts)). With the switch off, every screen draws
exactly as before. This is the one switch between two looks the system allows, and it goes when
1.5 ships: no other change may add one.

- **New screens are built for the new design,** from its tokens and primitives. A screen being
  redrawn keeps its old version under the switch until 1.5, and drops it then.
- **A skin is a variant of the new design.** The new design's tokens, primitives and frame apply
  in every skin (`:root:where([data-redesign])`), and each Bot wears its finish in every skin. A
  skin keeps its character as a variant of the new frame (`Skin.variant` in
  [`app/src/skins/types.ts`](../app/src/skins/types.ts)): whether the Bot rail and subthread list
  show, its own chrome above and below the page, its column, its type and shapes, in its
  `variant.css` under `[data-redesign][data-skin="<id>"]`. It opens no live connection of its own:
  the frame's serves it. A screen has one bar: a skin's bar holds one slot for the page's head
  tools (`SkinHeadSlot` in
  [`app/src/components/redesign-shell/head-slot.tsx`](../app/src/components/redesign-shell/head-slot.tsx)),
  and a page draws its head tools through `InSkinHead`, so they sit in the skin's bar rather than
  a second row under it. Where the skin's bar names the Bot or the page (`SkinVariant.names`), a
  conversation's head doesn't name it again. A bar with its own search says so, and the page's
  isn't drawn beside it. A skin's bars at the foot never cover the page, and a Bot is its one orb
  (`BotOrb`, in its saved finish) in every skin
  ([`app/tests/skins-redesign.test.tsx`](../app/tests/skins-redesign.test.tsx) holds every skin
  to this on Home, a main chat, a subthread and Settings). Today's skin (`skin.css`, its own `Frame`) applies only without the
  switch (`:not([data-redesign])`), and goes with it at 1.5.
- **A customer's theme still wins.** Its stylesheet comes after the new design's, so the standard
  shadcn variables it sets still restyle everything.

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

A screen is a few surfaces, one on another. Each level has its token, and the tokens are ordered.
In the new design:

| Level | Token | What it is | Light, dark | Edge and shadow |
| --- | --- | --- | --- | --- |
| Frame | `sidebar` | The first rail: the Bots. | #EFF0F3, #0B0B0E | None |
| Rail | `rail` | The second rail: a Bot's threads. | #F8F9FA, #111114 | None |
| Canvas | `background` | What the page sits in. | #FFFFFF, #171719 | None |
| Inset | `card` | A group on the canvas: a form, an approval, a table. The text color at 3.2% over the canvas in light, white at 4.4% in dark: a step darker than the canvas in light, lighter in dark. | | No border, no shadow |
| Raised | `popover`, `glass-base` | What floats: menus, pickers, the side panel, the message box. | #FFFFFF, #242428 | A lit top edge (`glass-light`), a fine edge (`glass-edge`) and `shadow-glaze`; the message box `shadow-draft` |
| Over | `popover` | Dialogs. | | `shadow-dialog` |

Text is `foreground` (#101116, #F2F2F4), secondary `muted-foreground` (#56585D, #B7B7BC) and
tertiary `soft` (#696B73, #A4A4A5): times, counts, captions. Focus is `ring` (#5E6AD2, #9DA5F9).

With the switch off, the levels are today's:

| Level | Token | What it is | Edge and shadow |
| --- | --- | --- | --- |
| Frame | `sidebar` | The sidebar and the window's edge. The darkest. | None |
| Panel | `background` | What the page sits in. | None |
| Card | `card` | A group on the panel: a form, a table, one thing such as a Bot's tile. The lightest. | A hairline border with a lit top edge (`border-lit`), no shadow |
| Beside | `popover` | What opens beside what opened it: menus, selects, popovers. | A border with a lit top edge and `shadow-lg` |
| Over | `popover` | What sits over the app: dialogs, sheets, the command menu. | A border with a lit top edge and `shadow-2xl` |

On a surface, a fill marks a part of it: `secondary` and `muted` for a button, a badge, a tile or a
table's header, `accent` for the highlighted row of a menu. Each surface and fill has a
`-foreground` for the text on it. Every line is `border`: the text color seen through, 10% in light
and 12% in dark, as Linear draws its lines. A line between things, a field's edge and the sidebar's
lines are the same value. Because it is see-through, a line is the same small step from whatever it
is drawn on: about 1.23:1 on any surface in light and 1.30:1 to 1.42:1 in dark. That is still too
faint to carry a control on its own.

A raised surface (a card, a menu, a dialog, the message box) has a lit top edge: its top border is
`border-lit`, as if light fell from above. In dark it is brighter than the sides (the text at 20%), in
light fainter (6%). The primitives use `border border-border border-t-border-lit`.

A line is one pixel of the screen: `--hairline`, 1px, and half a CSS pixel on a sharp (2x) screen.
Tailwind's `border`, `border-t` and `divide-y` take it as their width, and a drawn line (a
`Separator`, a menu's separator) is `h-(--hairline)`. A checkbox's and a radio's edge is the
control itself, so they ask for `border-1` and keep the full pixel. Safari, OpenBot Desktop on a Mac
and Firefox draw a half-pixel border; Chrome rounds a border up to 1px, so there only the drawn lines
are halved.

- **Choose the level by what the thing is,** never by the shade you want. A form is a card, and
  so is a list of rows (`PageRows`), split by lines inside it. If a card looks wrong where you
  put it, the layout is wrong, not the token.
- **In the page, the level is the color. Above it, the level is the shadow.** Nothing in the page
  has a shadow except the message box (`shadow-draft` in the new design, `shadow-xs` before it).
- **Neighbors never match.** In the new design the frame is darker than the rail and the rail darker
  than the canvas, in light; in dark the canvas is the lightest of the three and the frame the
  darkest. An inset group is a step from the canvas in both. Before it, the frame is darker than the
  panel and the panel darker than a card, in light and in dark. In dark, a fill on a card is lighter
  than the card, so a button never reads as a hole. A menu's highlight differs from the menu and
  from the panel.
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
  our `success`, `warning`, `in-progress`, the lit top edge (`border-lit`), the line width (`--hairline`) and the empty-state pattern's color. A new token needs agreeing first, a light and a dark
  value, and one meaning.
- **The new design adds its own, in `tokens/src/redesign.ts`:** `soft`, `rail`, `enabled` (a switch
  that is on), `alert` (Delete and other destructive actions in a menu or row, and a field's error;
  the design's orange-red, read as `destructive` outside it), `page-danger` (a settings page's
  filled Delete button and its fields' errors), the glass (`glass-base`, `glass-light`, `glass-edge`, `draft-edge`,
  `composer-face`, `float-tint`, `float-rim`, `saturation`, and `glass-under-dock`, how much of the
  transcript shows under the decision dock's glass), a Bot's reply bubble (`reply-bubble`, the
  neutral fill its words sit in), a settings page's fills (`page-active`
  for the chosen row, `page-pale`, `page-line` between rows, `page-field` for a field's edge), a
  switch's thumb (`switch-thumb`), the dimming behind the side panel and the search menu
  (`backdrop`), the shadows `shadow-glaze`, `shadow-draft`, `shadow-dialog`, `shadow-desk`,
  `shadow-dock`, `shadow-thumb`, and `shadow-reply-tools` and `shadow-reply-tray` (a reply's tools
  floating over its bubble, on paper and on glass), the type steps `text-body`,
  `text-conversation`, `text-bubble` and `text-input`, the curved corners (below) and a finish's
  roles ([Bot finishes](#bot-finishes)). Each has a light and a dark value where it is a color, and
  outside the new design each reads the scheme's token that means the same, so a stock shadcn theme
  still restyles what uses them.
- **No token for a state.** Not `--color-primary-hover`. A stock shadcn theme doesn't set it, so it
  stays at our value while everything else changes, and the theme is broken. A state is made from
  the tokens there are, as shadcn does it: hover is `hover:bg-primary/80` or `hover:bg-muted`,
  disabled is `disabled:opacity-50`, focus is a solid ring in `ring` (see
  [Primitives](#primitives)), invalid is `destructive`. A token for a component is the new design's
  named corners and shadows only (the message box, a bubble, the request dock, a picker's pill, a
  switch): the design measures them apart from the scale, and nothing else gets one.
- **A token is a token wherever it is declared.** `:root`, `.dark`, `@theme` or a component's own
  stylesheet: the rules above hold for all of them. The test reads only `:root` and `.dark`; the
  rule is wider than the test.
- **The shared scales keep their meaning.** `rounded-lg`, `text-sm`, `p-4` and `shadow-lg` mean
  what they mean in Tailwind and shadcn. Rectilinear corners all come from the one `--radius`
  times its step's scale (`--radius-sm-scale` and the rest, in `theme.css`). The new design sets
  `--radius` to 3px and every scale to 1, so every row, control, menu, dialog and panel has the same
  3px corner. Today's design keeps 12px and its steps. Don't set `--radius-lg` and its neighbors to
  pixel values of your own. The spacing grid is Tailwind's own. The type scale is Tailwind's times
  15/16, set once in `theme.css` (`text-sm` is 13.125px), because Inter at Tailwind's own sizes read
  a size too big.
- **The phone layout is one variant.** `phone:` applies in a window at most 820px wide, or at most
  950px wide and 500px tall (a phone on its side), as the design lays a phone out. Write
  `phone:rounded-composer-phone`, never the two media conditions by hand. `touch:` applies on a
  touch screen at any width (a coarse pointer), and `tap:` wherever a finger is the pointer or the
  window is a phone's: the design's 44px targets are `tap:`, so a touch tablet wider than a phone
  gets them too.
- **Text sizes are the design's.** A named step carries its size, line height and tracking:
  `text-body`, `text-conversation`, `text-bubble`, `text-input`, `text-heading` (and
  `text-heading-phone`), `text-bot-name-phone`, `text-driver` (`-narrow`, `-name`), `text-action`,
  `text-divider`, `text-scope`. Every other size the design sets in pixels is a plain step named
  by its size, `text-13` or `text-12.5` (`SIZES` in `tokens/src/redesign.ts`), with the line
  height and tracking written beside it (`leading-[1.25] tracking-[-0.012em]`). Never
  `text-[13px]`.
- **`cn()` knows every name.** It resolves clashing classes, and it learns the theme's text sizes,
  corners and shadows from the token source (`THEME_NAMES` in `app/src/lib/utils.ts`), so
  `text-13` beside a text colour keeps both. A name added to `theme.css` by hand goes in that
  list too; `app/tests/cn-theme-names.test.ts` fails on any it doesn't know.
- **The curved corners are named.** The message box is `rounded-composer` (28px; 26px on a phone,
  `rounded-composer-phone`), at Home `rounded-composer-home` (25px; 24px on a phone), a bubble
  `rounded-bubble` (24px; 22px), the request dock's top `rounded-dock` (24px; 21px when narrow), a
  picker in the message box `rounded-pill` (18px), a switch's track `rounded-switch` (20px). Round
  things are `rounded-full`.
- **Weights are the design's numbers.** Inter is variable, and the new design sets each weight
  exactly: Send 550, Allow once 570, a quick reply 535, a decision's title 605, and so on. Write
  `font-[550]`; the weights the design uses are listed in `WEIGHTS` in `tokens/src/redesign.ts`, and
  [`app/tests/redesign-weights.test.ts`](../app/tests/redesign-weights.test.ts) refuses any other
  number. Body text is `text-body` (14px, line 1.42, tracked -0.015em), a conversation
  `text-conversation` (15.5px), every field `text-input` (16px, on every device).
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
  for a page's own menu, Settings and Admin, and the app's main sidebar keeps `default` (32px).
  `SelectTrigger`'s `row` (44px) is the menu in one of the new design's settings rows, and its
  `filter` variant, beside shadcn's boxed `default`, is the new design's compact filter menu: its
  words and a plain down chevron, no box, and the same focus ring.
- **A control that goes to another address is a link, whatever it looks like.** A `Button` that
  draws a router `Link` or an `<a href>` through `render` keeps the button's look and is a link: no
  `role="button"`, and Space doesn't follow it. Links navigate and buttons act (WAI-ARIA APG, the
  Link and Button patterns). A test finds it by role `link` and its name.
- **A menu is the app's `Select`, never a native `<select>`.** Safari draws a native one about 22px
  tall whatever its height and padding say, and opens the system's list, not ours.
- **A button's label is semibold** before the new design and the design's weight in it, and its
  keyboard focus is every control's solid ring (below), the same on every variant. Its corner is a
  control's, `rounded-md`, from `--radius`.
- **One system.** No second kit beside the first, no "legacy" mode, no variant that switches
  between two looks. The `redesign` switch is the one exception, until 1.5 ships
  ([above](#the-new-design-and-the-one-it-replaces)). A skin keeps its own layout and wears the scheme's colors: it sets none of
  them under `:root[data-skin]`, in today's design or the new one, and each color role of its own reads the scheme's token that means
  the same (`--opendots-label: var(--muted-foreground)`). A state it draws is made from those
  tokens, as any state is: a hover is half the fill it leads to
  (`color-mix(in oklab, var(--secondary) 50%, transparent)`). Apart from the `redesign` switch, if a
  change needs a switch to keep old screens as they were, it is the wrong change.
- **Every state, both modes.** A primitive is done when rest, hover, focus, pressed, disabled and
  invalid are all drawn, in light and in dark, and the keyboard reaches it.
- **An alert is named by its title.** An `Alert` with an `AlertTitle` points `aria-labelledby` at it,
  so a screen reader names the notice before reading it, and a test finds it by role and name. With
  no title it has no name, and a name the caller gives wins. Don't wire the id by hand in a screen.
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
with David on 2026-12-10. A destructive menu row's color is `alert` (its words, its icon and this
fill under the pointer), set once on the dropdown and context menus' row, so a menu's own stylesheet
colors only its plain rows.

- **Why.** At 10% over the old dark blue-gray surfaces, the surface's blue wins: a red came out a violet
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

## Bot finishes

In the new design each Bot has a finish: one of 16, twelve colors and four metals (Ruby, Coral,
Tangerine, Sun, Citron, Jade, Lagoon, Azure, Cobalt, Violet, Orchid, Marble, Silver, Gold, Bronze,
Onyx), each with a light and a dark paint, in [`tokens/src/finishes.ts`](../tokens/src/finishes.ts).
A Bot's finish is the one color beyond the scheme, and it marks only what belongs to that Bot:

| Role | Token | Where |
| --- | --- | --- |
| The Bot's color | `bot` | The unread dot, the needs-you mark, the caret and selection (mixed with the text), the focus glow of its message box, Home's art |
| Selected row | `bot-selected`, `bot-marker` | Its row in the rails, and the mark on it |
| Sent bubble | `bot-message` | What the person sent it |
| Send, empty | `bot-idle`, `bot-idle-ink` | Send with nothing to send |
| Send, ready | `bot-ready`, `bot-ready-ink` | Send with something to send |
| Quick replies | `bot-choice`, `bot-choice-ink`, `bot-choice-edge` | A question's answers in the message box |
| Allow once | `bot-action`, `bot-action-ink`, `bot-stroke` | The approving action of its requests |
| Outline | `bot-edge` | Keeps Marble and Onyx visible on a selected row or a bubble |
| As text | `bot-signal` | Small type in the Bot's colour, such as a row's flag or the driver bar's Review: the badge with its OKLCH lightness held at most 0.455 in light and at least 0.79 in dark |

- **The finish is set by the element it belongs to,** with `data-finish="<name>"`: the conversation
  for its Bot, each row and each request for the Bot that owns it. A row or approval belonging to
  another Bot shows that Bot's finish, never the open conversation's.
- **Which finish:** the Bot's saved finish, else the finish named like the orb palette its seed
  picks (`botFinish` in [`app/src/lib/finish.ts`](../app/src/lib/finish.ts)), so a Bot keeps its
  color family. A saved name this app doesn't know is drawn as the seed's finish and never written
  back.
- **Everything else stays neutral.** A finish never colors a heading, a page, a status or a
  decoration.
- **Contrast, unrounded.** Send's and a quick reply's words read at 4.5:1 on their fill, a quick
  reply's edge at 3:1 on the message box, the unread dot at 3:1 on the canvas and the rail, and the
  text at 4.5:1 on a bubble and a selected row, for all 16 in both themes. Coral's and Sun's ready
  Send clear 4.5 by about 0.05, so the test never rounds
  ([`app/tests/finishes.test.ts`](../app/tests/finishes.test.ts)).
- OpenBot Mobile keeps a written copy, `mobile/src/finishes.ts`, so a Bot has one color everywhere.
  Its new-design surfaces come from `mobile/src/redesign-palette.ts` (`REDESIGN_PALETTE`), every
  value in `tokens/src/redesign.ts` worked out to a hex it can draw.

## The rest of the look

[The look](app-guidelines.md#the-look) names the type, the corners, the shadows, the sizes and the
icons a screen draws with. What it leaves to this page:

- **The new design's values are exact.** Its colors, corners, weights and type are the design's
  measured values, written once as tokens in `tokens/src/redesign.ts` and `tokens/src/finishes.ts`,
  never our nearest step. A screen still writes no pixel value of its own (`w-[91px]`,
  `h-[43px]`): a value the design measures that the tokens lack is added to them first, for every
  screen. A change of size is a change to a scale, for every screen at once, agreed first.
- **One typeface and one icon set, in every app.** Inter and Hugeicons' free set today, in the
  web app, OpenBot Desktop and the extension. Changing either is a change for all three at once,
  agreed first. It never lands in one app. Inter covers Latin, Cyrillic, Greek and
  Vietnamese, each subset fetched only when a page uses it; other scripts are drawn in the
  system's face.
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
  line (`border`, `input`) is about 1.23:1 in light and 1.30:1 to 1.42:1 in dark, so such an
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
| [`tokens/tests/generated.test.ts`](../tokens/tests/generated.test.ts) | Every app's copy of the scheme, the new design's stylesheet and the phone's finishes are what the tokens write. |
| [`app/tests/finishes.test.ts`](../app/tests/finishes.test.ts) | All 16 finishes read in both themes (unrounded), each Bot keeps its seed's family, an unknown saved name is kept, and the stylesheet paints every finish only under the new design. |
| [`app/tests/redesign-paint.test.ts`](../app/tests/redesign-paint.test.ts) | In Chromium and WebKit, the new design's canvas, corners, finish fills and Bot-coloured text under the switch, the `phone:` variant at its edges, the same under the switch in each skin with all 16 finishes painting their Bot's controls, and today's look without the switch, in each skin or none. |
| [`app/tests/redesign-weights.test.ts`](../app/tests/redesign-weights.test.ts) | Every weight written by number is one of the design's. |
| [`app/tests/design-tokens.test.ts`](../app/tests/design-tokens.test.ts) | The surface levels keep their order, and `theme.css` declares only shadcn's tokens and ours. |
| [`app/tests/color-scheme.test.ts`](../app/tests/color-scheme.test.ts) | No class from Tailwind's palette in a screen. |
| [`app/tests/ui-look-guard.test.ts`](../app/tests/ui-look-guard.test.ts) | No corner, shadow, text size, `dark:` color or hand-drawn card of a screen's own. |
| [`app/tests/no-native-select.test.ts`](../app/tests/no-native-select.test.ts) | No native `<select>` in a component: a menu is the app's `Select`. |
| [`app/tests/ui-primitives-look.test.ts`](../app/tests/ui-primitives-look.test.ts) | Every primitive keeps the look's corner and shadow steps, a copied shadcn one included. |
| [`app/tests/ui-look-theme.test.ts`](../app/tests/ui-look-theme.test.ts) | The one radius, the icons' line, and every line in one see-through color. |
| [`app/tests/icon-set.test.ts`](../app/tests/icon-set.test.ts) | One icon set in the web app, the extension and OpenBot Desktop, taken from its module. |
| [`tokens/tests/grays.test.ts`](../tokens/tests/grays.test.ts) | Each mode's grays stop being one family on the sidebar's hue. |
| [`tokens/tests/contrast.test.ts`](../tokens/tests/contrast.test.ts) | Text reads on the surfaces it is set on (4.5:1) and the focus ring shows (3:1), in light and in dark. |
| [`app/tests/skins.test.ts`](../app/tests/skins.test.ts) | Every skin is a variant of the new design's frame; each of its stylesheets, today's and the variant, reaches only its own skin and design, sets every light token for dark too, sets none of the scheme's colors and no radius of its own; and it draws each state apart from, and stronger than, the one before. |
| [`app/tests/checkbox-contrast.test.tsx`](../app/tests/checkbox-contrast.test.tsx) | A checkbox's edge can be seen. |
| [`tokens/tests/status-fill.test.ts`](../tokens/tests/status-fill.test.ts), [`app/tests/status-fill-paint.test.tsx`](../app/tests/status-fill-paint.test.tsx) | A destructive or warning fill reads as its color in light and dark, and its words read on it ([Status fills](#status-fills)). |
| [`app/tests/status-tint-guard.test.ts`](../app/tests/status-tint-guard.test.ts) | No screen draws a destructive or warning tint of its own, in the web app, OpenBot Mobile or OpenBot Desktop. |
| [`app/tests/menu-alert-browser.test.ts`](../app/tests/menu-alert-browser.test.ts) | In Chromium and WebKit, light and dark, a destructive row in the dropdown and the context menu is `alert` in the new design and `destructive` outside it, at rest and under the pointer. |
| [`app/tests/page-style-guard.test.ts`](../app/tests/page-style-guard.test.ts) | A browser test styles its page with the app's whole stylesheet from [`app/tests/page-style.ts`](../app/tests/page-style.ts), never one built from the classes on the page or a list of its own, and reads a box with `drawnBox`, which throws on an empty one. |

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
