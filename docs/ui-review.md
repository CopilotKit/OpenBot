# Review an OpenBot UI change

Read the OpenBot guidelines before applying general advice about layout, copy, color or motion.
The project defines the components, vocabulary and themes used in a fix. Use `interface-review` to
find what a diff changed, `better-accessibility` to review interaction, and `break-ui` to test realistic
extremes in content. [App guidelines](app-guidelines.md) · [Design system](design-system.md) ·
[Screen layout](../.claude/skills/openbot-screen-layout/SKILL.md) ·
[Copy](../.claude/skills/openbot-copy/SKILL.md)

## Inspect states with the approval fixture

Invoke `state-machine` for one component when its real states are hard to reach. Read the production
state model. Put realistic data at its props, query cache or mocked HTTP boundary. Keep fixtures
under `app/tests` and render the production component with the app stylesheet, including when the
upstream skill suggests a scratch route. Reuse test fixtures when possible.
[State Machine](../.claude/skills/state-machine/SKILL.md)

To inspect approvals, install dependencies with the Bun version pinned in `package.json`, then run
the repository's browser test. If the browser binaries are absent, run
`bunx playwright-core install chromium webkit` first.

```sh
bun scripts/generate-app-config.ts
OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit \
  OPENBOT_APP_SHOTS=/tmp/openbot-approval-states \
  bun test app/tests/approval-answered-layout.test.tsx -t 'approval state and viewport review'
```

Open the `approval-states-*.png` captures. Each page shows the pending card with a long tool name
and omitted tool arguments, then the expanded Allowed once and Denied cards. The fixture serves
deterministic reads. At 390 px in light mode it also delays a simulated approval submission, then
returns a failure. The `submitting` and `submission-failed` captures show those states without sending
anything to a live service. A capture ending in `seeded-clipping.png` shows a
button deliberately oversized in the browser to check that the measurement can catch it.
[Browser fixture](../app/tests/approval-answered-layout.fixture.tsx) ·
[Browser test](../app/tests/approval-answered-layout.test.tsx)

## Audit an affected route

Invoke `viewport-audit` with the affected route and the states behind its menus, sheets and
dialogs. Use a local test account and skip destructive actions. Scope a whole-app sweep
explicitly. OpenBot ships `playwright-core`. Use the project's browser tests or an existing
Playwright browser session for the sweep. The upstream sweep helper expects the full `playwright`
package. [Viewport Audit](../.claude/skills/viewport-audit/SKILL.md)

- Check 320, 390, 768 and 1280 CSS pixels and both sides of any breakpoint the surface uses.
- Include light and dark mode, a skin and 200% text resize. Review relevant zoom results separately
  when a root font-size override differs from browser text zoom.
- Inspect page overflow, clipped controls, overlap and keyboard reachability. Check where focus
  goes after closing a dialog. Code blocks and tables can have their own scroll region.
- Use Chrome and Safari where available. Record the browser, widths, theme, state and any cases
  you could not reach. Verify announcements with assistive technology and name the pairing used.
  Browser screenshots and ARIA markup do not prove what was announced.

For a regression, give steps, the expected and observed behavior, and a screenshot or test that
reproduces it. Record pre-existing defects separately. Preserve a regression fixture when you
fix one.

## Run the lint pilot

Run `bun run lint:ui:pilot` from the repository root. The command reports a rule ID, source
location and repair hint for each finding in web app TSX and exits nonzero on findings or scan
errors. The comparison and per-rule decisions are in the pilot report.
[UI lint pilot report](../plans/ui-lint-pilot-results.md)
