# Bots first, OpenBot's one orb, Desktop's first screen: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task (Guido chose native execution, 2026-12-29). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Bots heads Admin settings; OpenBot's mark is the designers' orb everywhere; Desktop's Cloud
and Business pages are tidied, the Business one with the calendar on the page.

**Architecture:** Part 1 changes one list (`admin-sections.ts`). Part 3 changes two Desktop
components and their CSS. Part 2 moves the designers' orb data and silk pictures into `shared/`,
gives each app a renderer, adds one `OpenBotOrb` in the web app and swaps every `AgentOrb` for it,
then retires `AgentOrb` and `shared/agent-orb.ts`.

**Tech Stack:** React 19, TanStack Router, Tailwind (web app), plain CSS (Desktop), Vite
`import.meta.glob`, `bun test` (+ Playwright browser tests).

**Spec:** [admin-menu-and-desktop-setup-spec.md](admin-menu-and-desktop-setup-spec.md)

## Global Constraints

- No API, database or server change.
- Bots' own orbs keep their palette, tilt and states. Only OpenBot's own mark changes.
- An orb moves only by transforming the whole orb, never its drawing. Nothing moves under reduced
  motion.
- OpenBot's palette stays out of `ORB_PALETTES`.
- `shared/` stays plain TypeScript with no React. Pictures in `shared/` are plain files read with
  `import.meta.glob`, as `shared/marks/*.svg` are.
- Tests assert roles, names, hrefs, `data-` state and aria state, never copy beside them.
- App tests run from the repo root: `bun test app/tests/<file>`. Desktop tests: `bun test desktop/src/<file>`.
- Commits carry no Claude attribution.

## Review Focus

1. Bot admin off → Admin settings is exactly as today (no empty Bots group). Pinned in Task 1.
2. The Business calendar can't load (offline, timeout) → the page still shows **Book a demo** to the
   browser and the three rows, with no layout jump. Pinned in Task 3.
3. OpenBot Cloud picked → no request to Calendly. Pinned in Task 3.
4. Reduced motion → no OpenBot orb animates in any state, including Desktop's click. Pinned in
   Tasks 6 and 7.
5. Desktop's bundled CSP after the inline orb stylesheet goes → no violation, `style-src 'self'`.
   Pinned in Task 7.

---

### Task 1: Bots first in Admin settings

**Files:**
- Modify: `app/src/components/admin/admin-sections.ts` (`withBotAdministration`)
- Modify: `app/src/components/admin/admin-sidebar.tsx` (drop `revealBots`, which kept a below-the-fold
  Bots row in view)
- Modify: `app/tests/admin-sections.test.ts`, `app/tests/bot-admin-opens-tabs.test.ts`,
  `app/tests/settings-admin-switch-browser.test.tsx` (test title only)
- Modify: `docs/how-openbot-works.md` ("Open Settings and Admin settings")

**Interfaces:** Produces `withBotAdministration(sections, offered): readonly AdminSection[]`, same
signature; offered → `[{ title: "Bots", items: [BOTS_ENTRY] }, ...sections]` with no Bots under
Organization.

- [ ] Test in `admin-sections.test.ts`: `withBotAdministration(ADMIN_SECTIONS, true)[0]` is
  `{ title: "Bots" }` with items' `to` `["/bot-admin"]`, and no other group holds `/bot-admin`;
  `withBotAdministration(ADMIN_SECTIONS, false)` equals `ADMIN_SECTIONS`.
- [ ] Rewrite `bot-admin-opens-tabs.test.ts`'s "the Organization group offers Bots…" test to the
  same rule (Organization's first entries are People, Teams, Permissions in both cases).
- [ ] Run both; the new assertions fail.
- [ ] Change `withBotAdministration`; remove `revealBots` and its `ref`.
- [ ] Run `bun test app/tests/admin-sections.test.ts app/tests/bot-admin-opens-tabs.test.ts app/tests/new-ui-component.test.tsx` → pass.
- [ ] Docs: "**Organization → Bots**" → "**Bots**, at the top of the menu".
- [ ] Commit.

### Task 2: OpenBot Cloud page spacing (Desktop)

**Files:** Modify `desktop/src/setup-page-first.css`; Test `desktop/src/setupLayout.approved.browser.test.ts`.

- [ ] Remove `.welcome.page-first .cloud-sign-in > .row { margin-top: 80px }`.
- [ ] `.welcome.page-first > .welcome-task:has(> .cloud-sign-in)`: `padding-top: 16px` so the
  paragraph follows the subline as the next paragraph of one block. The row keeps the shared
  `48px`; the footnote sits `12px` under the row.
- [ ] Browser test (Cloud picked, every listed size): the gap from the paragraph's bottom to the
  button's top equals the Connect page's gap from its text to its row (± 1px), and the subline-to-
  paragraph gap is ≤ 24px.
- [ ] Screenshot before/after, light and dark, at the listed sizes.
- [ ] Commit.

### Task 3: OpenBot for Business: the calendar on the page (Desktop)

**Files:**
- Modify: `desktop/src/BusinessBooker.tsx` (page layout; `BookADemo`'s `page` step and Back go)
- Modify: `desktop/src/styles.css` (`.business-page`, drop `.business-all`, `.book-a-demo.booking-step` rules),
  `desktop/src/setup-booking.css` (drop booking-step rules), `desktop/src/setup-navigation.css` and
  `desktop/src/setup-layout.css` (drop `.booking-step` selectors)
- Test: `desktop/src/BusinessBooker.test.tsx`, `desktop/src/App.test.tsx`,
  `desktop/src/setupLayout.approved.browser.test.ts`, `desktop/src/setupLayout.browser.test.ts`
- Docs: `desktop/TELEMETRY.md` (`business_opened` line if it describes the old page), any `docs/`
  passage on Desktop's Book a demo step

**Interfaces:** `BusinessBooker({ way, head, layout, place })` unchanged. Page layout: `head`, way
line + marks, a `.business-calendar` section holding `BookADemo` without its own heading (the
calendar at Calendly's reported height, the card path's `BookingCalendar` with `fit={false}`, or the
fallback), then `.business-features` (three rows). No `.business-all`. `layout="card"` unchanged.

- [ ] Tests (BusinessBooker.test.tsx, page layout): an `iframe` (the calendar) or its loading
  status is present with no click; the three `h3` rows follow it in DOM order; no list named
  "Everything it adds"; no button named "Book a demo"; offline → a link named "Book a demo" with
  `href` `BUSINESS_URL` and the rows still present. App.test.tsx: with Cloud picked, no `iframe`
  exists in the document.
- [ ] Run; they fail.
- [ ] Implement; delete the booking step, Back, focus hand-back refs and their CSS.
- [ ] Update the approved browser test "loading, ready and fallback reserve the same surface and
  Back" to the page: loading, ready and fallback keep the calendar section's top and the rows' top
  at the same y (± 1px), at every listed size; no Back.
- [ ] Run the Desktop unit tests and the setup layout browser tests touched → pass. Screenshots.
- [ ] Docs, TELEMETRY.md. Commit.

### Task 4: The designers' orb as shared data

**Files:**
- Create: `shared/orb.ts` — `Rgb`, `OrbSilk`, `OrbName`, `OrbPalette`, `OrbLook`, `OPENBOT_ORB`,
  `ORB_GRADIENTS` (`{ sweep, hot, light, rim, foot }` as `gradientTransform` strings), `ORB_FOOT_BOX`,
  `ORB_SILK_SIZES = [24, 32, 48, 64, 96, 128, 192, 256]`, `silkSizeFor(size: number): number`,
  `fadeToWhiteStops(rgb: Rgb): { offset: number; color: string; opacity: number }[]`,
  `orbRgb(rgb: Rgb): string`
- Move: `app/src/assets/orb-silk/*.webp` → `shared/orb-silk/*.webp`
- Modify: `app/src/components/agents/bot-orb.tsx` (reads `shared/orb`, silk via
  `import.meta.glob("../../../../shared/orb-silk/*.webp", { eager: true, import: "default" })`),
  `app/src/lib/orb-palette.ts` and `app/src/lib/orb-look.ts` (types and `OPENBOT_ORB` re-exported from
  `@openbot/shared/orb`)

- [ ] Run the existing orb tests (`bun test app/tests/ -t orb` scope: every file matching `*orb*`) → record passing.
- [ ] Move data and pictures; `BotOrbArt` output unchanged.
- [ ] Re-run → pass, same markup (snapshot `renderToStaticMarkup(<BotOrbArt look={…} size={28}/>)`
  before and after; equal apart from asset URLs).
- [ ] Commit.

### Task 5: OpenBot's palette matches the app icon

**Files:** Modify `shared/orb.ts` (`OPENBOT_ORB` values and comment); Test `app/tests/orb-palette.test.ts`.

- [ ] Sample `desktop/src-tauri/icons/orb.png` (decoder already in the repo's devDependencies; if
  none, read pixels in a Playwright page) at the five layer places: top-left hot spot, sweep start
  (upper left), sweep end (foot), rim (lower left edge), foot glow (lower right). Set `from`, `to`,
  `hot`, `rim`, `glow` and recompute `mesh`/`deep` the way the file says they're read.
- [ ] Test: `OPENBOT_ORB` is farther than the existing minimum from each of `ORB_PALETTES` (reuse the
  file's distance helper); its `hot` and `glow` lie within the stated OKLab distance of the sampled
  icon colors (constants in the test, with where they came from).
- [ ] Render the Home field and Business orb, screenshot before/after. Commit.

### Task 6: `OpenBotOrb` in the web app, everywhere

**Files:**
- Create: `app/src/components/agents/openbot-orb.tsx`
- Modify: every `<AgentOrb` call site in the spec's table (re-grep first); `app/src/styles.css`
  (`.openbot-orb` state rules)
- Test: `app/tests/openbot-orb.test.tsx`; update `skins-openduet-frame.test.tsx` (`.agent-orb` →
  `[data-orb=openbot]`), `skins-openduet-motion.test.ts` comment

**Interfaces:**
`OpenBotOrb({ size: number | string; state?: OpenBotOrbState; className?: string; still?: boolean })`,
`type OpenBotOrbState = "idle" | "listening" | "thinking" | "streaming" | "done" | "error"` (the
`AIState` names, so call sites keep their values). Renders
`<span class="openbot-orb" data-orb="openbot" data-state={state} aria-hidden>` around `BotOrbArt`
with `{ ...OPENBOT_ORB, tilt: 0 }`. A string size (`"28px"`, `"100%"`) sets the box; the silk is
picked from the box's measured px (fallback 56).

CSS (`@media (prefers-reduced-motion: no-preference)` only): `thinking`/`streaming` → the existing
`bot-orb-breathe`; `listening` → `scale(1.06)` and a brighter `filter: brightness(1.06)
saturate(1.1)`, 250ms ease; `done` → one `scale(1 → 1.08 → 1)` 400ms; `error` → `translateX(0,-3,3,0)`
180ms. `still` sets `data-still` and no animation.

- [ ] Test `openbot-orb.test.tsx`: renders `data-orb="openbot"` and `data-state`; the New Bot sheet's
  orb goes `idle` → `listening` once named → `thinking` while creating → `done` (drive the sheet as
  its existing test does); the sidebar's home link contains `[data-orb=openbot]`; a sign-in page
  contains it.
- [ ] Run; fail. Implement; swap every call site (the New Bot sheet keeps `layoutId` on its wrapper).
- [ ] `git grep "<AgentOrb" app/src` → empty. Run orb, sheet, sidebar, skins and sign-in tests → pass.
- [ ] Screenshots: sidebar (light, dark), sign-in, New Bot sheet, voice skin header. Commit.

### Task 7: Desktop draws the same orb; the old orb goes

**Files:**
- Modify: `desktop/src/Sections.tsx` (`Orb` draws a plain-JSX copy of `BotOrbArt` from
  `shared/orb`), `desktop/src/orbNotice.ts` (noticed level drives `--orb-scale` and `--orb-glow` only;
  no swirl), `desktop/src/styles.css` (`.orb` rules; glow from `OPENBOT_ORB.glow`)
- Modify: `desktop/src-tauri/tauri.conf.json` CSP `style-src 'self'`; `setupLayout.browser.test.ts`
  CSP expectation
- Delete: `app/src/components/agents/orb/agent-orb.tsx`, `shared/agent-orb.ts`,
  `app/tests/agent-orb-shared.test.ts`, `app/tests/agent-orb-zoom.test.tsx`; `ai-core.tsx` only if
  nothing else imports it after Task 6 (else keep the type the voice skin uses)
- Test: `desktop/src/Sections.test.tsx`, `desktop/src/orbNotice.test.tsx`, and a markup parity test:
  `desktop/src/orbParity.test.tsx` renders Desktop's art and the app's `BotOrbArt` (imported by
  relative path) with `OPENBOT_ORB` at 32px through `renderToStaticMarkup`, ids normalized, asset
  URLs normalized → equal. If the app file can't be imported from a Desktop test (its `@/` alias),
  move the parity test to `app/tests/` importing Desktop's art instead.

- [ ] Tests: the lockup's mark has `[data-orb=openbot]` and an `svg` with a `clipPath`; a click sets
  `--orb-scale` above 1 and back to 1 by `NOTICE_MS`; reduced motion → click changes nothing; the
  parity test.
- [ ] Run; fail. Implement. Remove the inline `<style href>`.
- [ ] Update CSP + its test. Delete the old orb files; `bun run --cwd app check-types` and desktop's
  typecheck pass; `git grep -n "agent-orb\|AgentOrb"` shows only history-free mentions (fix comments).
- [ ] Run Desktop unit tests, setup layout browser tests, app orb tests → pass. Screenshot the setup
  window's rail, light and dark, 32px and 22px lockups. Commit.

### Finish

- [ ] Run the checks CONTRIBUTING.md names for app and Desktop (format, lint, typecheck, tests).
- [ ] Open the pull requests (one per part is fine; or one branch if Guido prefers), name the docs
  passages, ask David to look at the Business page, and open the server repository's screen-guide
  wording PR for Bots.
