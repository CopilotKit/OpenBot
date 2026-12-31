# Bots at the top of Admin settings, OpenBot's one orb, and Desktop's first setup screen

Web app (`app/src`), OpenBot Desktop (`desktop/src`), `shared/` · Based on `ff73faa8a` (main,
2026-12-29) · Branch `guido/admin-menu-and-desktop-setup`

Three items from the design queue, specified together because two touch the same orb and all three
are small, visible polish reported in #openbot-dogfooding on December 28, 2026.

| Queue item | Reported by | In this spec |
| --- | --- | --- |
| [OB-DESIGN-15: Move Bots to the top of the Admin settings menu](https://app.notion.com/p/4453aa381852814189e7fdc7ccedfe43) | Atai | Part 1 |
| [OB-DESIGN-13: First setup screen in OpenBot Desktop](https://app.notion.com/p/4443aa38185281338c2dd677949cc438) | Sam | Parts 2 and 3 |
| [OB-DESIGN-16: UI components under Organization, plus button, New UI component](https://app.notion.com/p/4453aa381852816282b9f755a19c9986) | Atai | **Out: already done.** Dave built and merged it in #4583 on December 28. Its Notion row can move to Shipped. |

No API, database or server behaviour changes. The one server-side touch is the wording of the
screen guide entry for Admin settings (part 1).

## Why

- **Bots first.** In Admin settings, Bots is the thing an admin opens most where Bot admin is on,
  and today it sits under Organization, after Teams, near the bottom of a long menu. Atai asked for
  it first.
- **One OpenBot orb.** OpenBot shows two different orbs. The designers' orb (Figma "OpenBot
  Redesign", drawn in the web app by `BotOrb`, and on the app icon since #3171) is the current one.
  The older orb (`AgentOrb`, a CSS conic mesh with a dot pattern) is still OpenBot's mark in the
  sidebar's top left, on the sign-in and error pages, and in Desktop's setup window. Sam saw the
  old one in Desktop's corner and in the app, and called both out of date.
- **Desktop's first screen.** It is the first thing a new Desktop user sees. On OpenBot Cloud the
  heading, the paragraph and the sign-in button sit apart in large, uneven gaps. On OpenBot for
  Business the page is three rows of summary and a two-column list of thirteen features, with the
  booking calendar one click behind **Book a demo**. Sam would put the calendar on the page.

## Goals

1. Bots is the first entry of Admin settings, in the sidebar and on the Admin overview, wherever Bot
   admin is offered.
2. Every place that draws OpenBot's own mark draws the designers' orb, in OpenBot's colors, which
   match the app icon's orb. One drawing serves the web app and Desktop.
3. Desktop's OpenBot Cloud page reads as one block with even spacing.
4. Desktop's OpenBot for Business page leads with the calendar, not with text.

## Non-goals

- Bots' own orbs. Each Bot keeps its palette and its seed-picked look. Only OpenBot's own mark
  changes.
- The phone. OpenBot Mobile's splash and tab glyph come from the app icon pipeline
  (`desktop/src-tauri/icons/orb.png`), which is already the designers' orb. The builder confirms
  this when checking the result and raises it if it turns out not to be so.
- The app icon, the tray icon, the favicon. They are already the designers' orb.
- The Self-Contained page, the left rail's choices, **Connect to it**, and every later setup step.
- New words on the Business page beyond what the layout change needs. Copy stays as it is unless a
  line is removed.
- Any change to the booking itself: the same Calendly event, the same UTM tags, the same fallback.

## Anti-goals

- A Bot that can be mistaken for OpenBot. OpenBot's colors stay out of the eight Bot palettes
  (`ORB_PALETTES`), as they are today.
- An orb that costs frames. The designers' orb moves only by transforming the whole orb, never by
  redrawing its folds (the reason is in the `bot-orb-breathe` comment in `app/src/styles.css`: a
  page of redrawn orbs fell to 12 frames a second).
- A Business page that hides what it adds behind a click and loses the people who are not ready to
  book. The three summary rows stay reachable without opening anything.
- A first screen that shows an empty box while the calendar loads, or a dead one when it can't.

## Approaches considered

For the orb, three ways were weighed. **A was picked** (Guido, 2026-12-29).

- **A. Retire the old orb.** OpenBot's mark everywhere becomes the designers' orb in OpenBot's
  palette. Where the old orb showed a state (making a Bot, voice, Desktop's click), the new one
  shows it with motion of the whole orb. Desktop gets the same drawing from `shared/`. One orb, one
  drawing. Larger change, touches about 20 call sites.
- B. Swap only the still marks and keep the old animated orb where it shows a state. Smaller, but
  two OpenBot orbs stay in the product, which is the mismatch reported.
- C. Repaint `AgentOrb` to look like the designers' orb and keep its API. Smallest diff, but the old
  orb is drawn a different way, so matching the look means a second drawing of the same orb next to
  `BotOrb`.

Bots at the top and the two Desktop pages each had one sensible way, described below.

## Part 1: Bots at the top of Admin settings

**Today.** `ADMIN_SECTIONS` in `app/src/components/admin/admin-sections.ts` is the one list both the
Admin sidebar and the Admin overview draw. `withBotAdministration` inserts `BOTS_ENTRY` (`/bot-admin`)
into Organization, after Teams, only where Bot admin is offered (`useBotAdmin`, currently the test
group).

**Change.** Where Bot admin is offered, `withBotAdministration` puts a group titled **Bots** with the
one **Bots** entry at the very top, above Routines, and no longer adds Bots under Organization. Where
it isn't offered, nothing changes: no empty group, no heading. This follows the menu's existing
pattern of a group with one entry of the same name (Skills, Approvals, Vault).

The entry keeps its title, icon, description and address. The overview draws the same group first,
because it reads the same list.

**Words and guides.**
- `docs/how-openbot-works.md`, "Open Settings and Admin settings": "**Organization → Bots**" becomes
  "**Bots**, at the top".
- The screen guide served by the server (`how_do_i`, in the server's repository): its Admin settings
  entry, wherever it says Bots is under Organization, says it is first. No new job, so no new tool.
  This is a server pull request of its own; the app change does not wait on it, because no app code
  calls anything new.

**Tests.** Update `app/tests/admin-sections.test.ts`: with Bot admin offered, the first group is
Bots with `/bot-admin` as its only entry, and Organization has no Bots entry; without it, the groups
are as today. If a browser test draws the Admin sidebar with Bot admin on, assert the first link's
name and `href`, not its position in pixels.

## Part 2: OpenBot's one orb

### What exists

- **The designers' orb.** `BotOrbArt` and `BotOrb` in `app/src/components/agents/bot-orb.tsx` draw it
  in SVG from Figma's own gradient transforms, over a ladder of silk pictures
  (`app/src/assets/orb-silk/{24..256}.webp`), from an `OrbLook` (a palette plus a fold tilt).
  `OPENBOT_ORB` in `app/src/lib/orb-palette.ts` is OpenBot's palette (periwinkle), kept out of the
  eight Bot palettes. Home's field (`app/src/lib/home-field.ts`) and the Business orb
  (`app/src/components/edition/business-orb.tsx`) already draw OpenBot with it. A `.bot-orb`
  breathes when `data-variant="live"` (`app/src/styles.css`).
- **The old orb.** `AgentOrb` in `app/src/components/agents/orb/agent-orb.tsx`, with its states
  (`AIState` in `ai-core.tsx`: idle, listening, thinking, done, error, and an audio amplitude), built
  on `shared/agent-orb.ts`. Desktop draws the same old orb from `shared/agent-orb.ts` in
  `desktop/src/Sections.tsx`, with a click reaction in `desktop/src/orbNotice.ts`.

### Where OpenBot's mark is drawn with the old orb today

From `git grep "<AgentOrb"` on `ff73faa8a`; the builder re-runs it, since the list can grow.

| Place | File | State shown |
| --- | --- | --- |
| Sidebar's top left (home) | `app-sidebar/section-strip.tsx` | none |
| Sign-in, company sign-in, invite, being deleted, no or other organization, version gate, route error, unavailable, support refused or ended, embed refused | `routes/sign.tsx`, `auth/*`, `routes/accept-invite.tsx`, `layout/*`, `organizations/*`, `routes/support-ended.tsx`, `routes/embed-refused.tsx` | none |
| The message box's To field | `channels/to-field.tsx` | idle |
| New Bot sheet, and the created view it travels to | `agents/new-bot-sheet.tsx` | idle, listening while named, thinking while busy, done |
| Voice skin's header button | `skins/openduet/header.tsx` | the conversation's state, and dictation |
| Dots and Fuse skins' frames | `skins/opendots/frame.tsx`, `skins/openfuse/frame.tsx` | none |
| Desktop's setup window corner | `desktop/src/Sections.tsx` | a half-second "noticed you" on click |

### Change

1. **One drawing, shared as data.** `shared/` stays plain TypeScript with no React, as it is today:
   about a dozen packages import it (the extension, mobile, management-agent, examples, scripts)
   and most have no React. So, following `shared/agent-orb.ts`'s precedent, what moves into
   `shared/` is the drawing's data: the Figma gradient transforms and the foot box, the
   fade-to-white stops, the `OrbLook` and `OrbPalette` types, `OPENBOT_ORB`, the silk ladder's sizes
   and the "nearest silk" rule, and any CSS as a string. The silk `.webp` files move to a folder
   under `shared/` as plain files, as `shared/marks/*.svg` are, and each app imports them through
   its own bundler (Desktop already does this for marks with `import.meta.glob`). Each app keeps a
   small SVG renderer of its own: the web app's `BotOrbArt` reads from `shared/`, and Desktop gets
   a plain JSX one. *(Builder check call: this keeps `shared/` free of React and images in its
   package config. The cost is two copies of the SVG markup, so a test renders both for the same
   look and compares the markup they produce.)* The web app's `BotOrb`, `orb-look.ts` and
   `orb-palette.ts` keep their behaviour for Bots.
2. **OpenBot's colors match the app icon.** Tune `OPENBOT_ORB` so OpenBot's mark reads as the app
   icon's orb (`desktop/src-tauri/icons/orb.png`, from Figma "OpenBot (MASTER)", App Icon): pink at
   the top left, through violet, to blue and cyan at the lower right. Today's periwinkle runs purple
   to pale blue with no pink. The method follows `orb-palette.ts`'s own: match the rendered orb to
   the icon's orb within a stated OKLab distance, and write the distance in the comment. Home's
   field and the Business orb draw `OPENBOT_ORB`, so they shift with it; that is intended. The new
   colors stay apart from the eight Bot palettes (`orb-palette.test.ts`).
3. **One component for OpenBot's mark.** A small `OpenBotOrb` (name is the builder's) draws the
   shared art with `OPENBOT_ORB`, untilted, at a given size, and takes a state. Every place in the
   table draws it instead of `AgentOrb`.
4. **States as motion of the whole orb.** The new orb shows a state the way `BotOrb` already does:
   by transforming and lighting the whole orb, never by moving the folds inside it.
   - idle, and every place in the table with no state: still.
   - thinking or busy (New Bot sheet while it works, voice header while the Bot works): the existing
     `live` breathe.
   - listening (New Bot sheet once named, voice header while dictating): a slightly larger scale and
     a brighter glow, held while the state lasts, eased in and out.
   - done: one short swell and settle, as the old orb's spring did.
   - error: the old orb's short sideways shake.
   - audio amplitude (voice header): scales the orb, capped as the old orb caps it
     (`AMPLITUDE_SCALE_GAIN` 12%), through a transform only.
   - Desktop's click: the same half-second "noticed you" timing as `orbNotice.ts` (rise 150 ms,
     settle 350 ms), as a scale and glow on the whole orb. The mesh swirl it has today goes, since
     the new orb has no mesh.
   - Nothing moves with reduced motion asked for. An orb held still off screen (`still` today)
     stays still.
5. **The New Bot sheet's flight.** The orb keeps its shared layout id, so it still travels from the
   sheet's header to the created view.
6. **Retire the old orb.** Once nothing draws it, delete `AgentOrb`, `ai-core.tsx`'s orb-only parts,
   `shared/agent-orb.ts` and its tests. Anything else still using `ai-core.tsx` (the audio amplitude
   hook, for example) stays.

### Size and placement

Each place keeps its current size and position. The designers' orb has no dot pattern and a
softer edge than the old one, so at 24 to 28 px (sidebar, To field) check that it still reads as a
round mark against the sidebar in light and dark, and keep its glow inside its box where something
sits right next to it (see `ORB_GLOW_REACH` today and `conversation-intro-halo.test.tsx`).

### Tests

- A test that every place in the table draws OpenBot's mark through the new component: render each
  page or component and assert the orb's `data-` marker (for example `data-orb="openbot"`), not its
  pixels. A test that no file imports `AgentOrb` once it's deleted is the typechecker's job.
- `orb-palette.test.ts`: OpenBot's palette stays apart from the eight, and within the stated
  distance of the icon's orb.
- New Bot sheet: the orb's `data-state` follows idle, listening, thinking and done as the sheet
  moves through naming and creating.
- Desktop: the corner orb is the shared drawing, and a click sets and clears its noticed state.
  Update `desktop/src/orbNotice.test.ts` and the setup layout browser tests that look at the corner.
- Reduced motion: no orb animates.

## Part 3: Desktop's first setup screen

The screen is `desktop/src/Welcome.tsx` (`page-first` layout), with the rail in
`desktop/src/Sections.tsx`. Look at it at the window sizes the setup layout tests already use
(`setupLayout.approved.browser.test.ts`), in light and dark, before and after.

### OpenBot Cloud

**Today** (`CloudSignIn.tsx`, `setup-page-first.css`): heading and subline, then a large gap, the
paragraph, then the sign-in row at `margin-top: 80px` (`.welcome.page-first .cloud-sign-in > .row`),
so heading, paragraph and button float apart.

**Change.** One vertical rhythm on the page: heading, subline and paragraph read as one block, the
sign-in button follows at the same step the Connect and Self-Contained pages use between text and
their action (`margin-top: 48px` in the shared rule today), and the hand-off footnote sits right
under the button. Remove the Cloud-only `80px`. Where the gap between subline and paragraph comes
from is the builder's to find; it ends up as the page's ordinary paragraph spacing. The block stays
at the top of the pane, as the Business page's does, not centered.

### OpenBot for Business

**Today** (`BusinessBooker.tsx`, layout `page`): heading, the line "For your whole team. Book a demo
to see it.", the picked way's line, the cloud marks, **Book a demo**, three summary rows, and a
two-column list of every feature. **Book a demo** swaps the page for a booking step with Back and the
calendar sized to the pane (`BookingCalendar` `fit`). A calendar that can't load falls back to a
**Book a demo** link to `open.bot/business`.

**Change.** The calendar is on the page.

```
OpenBot for Business
For your whole team. Book a demo to see it.
Run it in your own VPC on AWS, Azure or GCP, or on-prem.   [aws][azure][gcp][k8s]

┌───────────────────────────────────────────────┐
│                                               │
│            Calendly, inline, fit              │
│                                               │
└───────────────────────────────────────────────┘

For your whole organization   Everyone signs in with single sign-on…
Where your Bots work          Your Bots work in Slack and Microsoft Teams…
In control                    You govern models, connectors and networks…
```

- Heading, line, the picked way's line and the cloud marks stay as they are.
- The calendar takes the place of the **Book a demo** button, using the same `BookingCalendar` the
  booking step uses, sized to fill the pane's width and a height that shows a month without the
  calendar scrolling inside itself at the setup layout tests' smallest window. Its loading,
  ready and fallback states keep the same reserved surface they have in the booking step today
  (the test at `setupLayout.approved.browser.test.ts`, "loading, ready and fallback reserve the same
  surface"), so the page doesn't jump.
- If the calendar can't load, the surface gives way to **Book a demo**, opening `open.bot/business`
  in the browser, as today.
- The three summary rows stay, under the calendar. The two-column list of every feature and "And
  tons more…" leave this page. They stay in the stacked card (`layout="card"`, the move screen) and
  wherever else `BUSINESS_FEATURE_GROUPS` is drawn; only the first screen's page drops them.
- The separate booking step, its Back button and the page's swap to it go, since the calendar is
  already on the page. The pane scrolls if the window is too short for all of it.
- Telemetry: no change. Pressing **Book a demo** records nothing today. `business_opened` fires
  when the Business page comes on screen (once per place per page load), and `business_booked`
  fires when a call is booked (`BusinessBooker.tsx`, `desktop/TELEMETRY.md`). With the calendar on
  the page, `business_opened` also means the calendar was shown, so the funnel from opened to
  booked still counts. No new event. *(Builder check call.)* `desktop/TELEMETRY.md`'s line for
  `business_opened` is updated if it describes the old page.
- The calendar loads only once the Business choice is picked, never in the background while
  OpenBot Cloud is showing, so a person who never looks at Business sends nothing to Calendly.

Sam's report and Dave's note said embedding Calendly is a new feature needing David's OK. The embed
already exists one click away (the booking step), so this is a layout change. It still changes the
first screen a sales prospect sees, so the pull request asks David to look at it.

### Tests

- Cloud: in the setup layout browser test, the heading, paragraph and sign-in button are in view
  together at every listed window size, and the gap from paragraph to button equals the Connect
  page's gap from its text to its action.
- Business: with the Business choice picked, the calendar frame is on the page with no click, the
  three summary rows are under it, and the full feature list isn't. Loading, ready and fallback keep
  the same surface. The fallback shows **Book a demo** with `href` `open.bot/business`. With OpenBot
  Cloud picked, no request goes to Calendly.
- `BusinessBooker.test.tsx` and the move screen's card test still pass unchanged for
  `layout="card"`.

## Docs

- `docs/how-openbot-works.md`: Bots at the top of Admin settings (part 1).
- `docs/desktop-install.md` or wherever Desktop's first screen is described: if a passage says
  **Book a demo** opens a booking step, it says the calendar is on the Business page. The builder
  searches `docs/` for it.
- The screen guide's Admin settings entry in the server's repository (part 1).

## Order and slicing

The three parts are independent and can be built in parallel, each in its own worktree and pull
request: Admin menu (web app only), the orb (web app, Desktop, `shared/`), the first screen
(Desktop only). The orb and the first screen both touch `desktop/src/Sections.tsx`'s neighbours;
whoever lands second rebases. Part 1's screen guide wording goes to the server's repository as its own
small pull request.

## Left to the builder

- Names: the shared orb module's path, the OpenBot orb component's name, its props.
- The exact OKLab distance for OpenBot's palette against the icon, and the listening scale and glow
  values, within the motion rules above.
- Where the Cloud page's extra gap comes from, and the cleanest CSS to remove it.
- The calendar's height rule on the Business page, within the "a month without inner scrolling at
  the smallest tested window" rule.
- Whether `ai-core.tsx` keeps a home once `AgentOrb` is gone, or what's left of it moves next to its
  remaining users.
