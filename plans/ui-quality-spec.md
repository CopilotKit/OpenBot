# UI review and Biome checks for OpenBot

Web app (`app/src`) · Based on `017906b68`

The review guide and pilot are implemented. Findings and promotion decisions are recorded in the
pilot report. [Review guide](../docs/ui-review.md) · [Pilot report](ui-lint-pilot-results.md)

## Decision

Keep OpenBot's design system and Biome. Add two ways to inspect UI that is hard to reach in normal
use. Try five [Outtrue rules](https://interfaces.dev/lint-rules) in Biome and decide which ones earn
a place in CI. This proposal changes developer tooling only. It does not change the product, add
another linter to CI, or replace any existing test.

A contributor working on an approval card should be able to see what happens after a denial, check
whether the answer fits on a phone, and catch an unlabeled icon button before asking for review.
Each check should tell them where the problem is and how to reproduce it.

## What already exists

- [Nine Interfaces skills](../.claude/skills/JAKUB-SKILLS-README.md) already cover accessibility,
  layout, typography, writing, color, motion, UI and review. Keep upstream files intact and pinned.
  [OpenBot's design system](../docs/design-system.md), [app guidelines](../docs/app-guidelines.md)
  and project skills take precedence when advice conflicts.
- [The approval browser test](../app/tests/approval-answered-layout.test.tsx) already exercises real
  interactions, reloads, themes and widths. Its fixture is a starting point for inspecting states.
- [Biome configuration](../biome.json) already scopes GritQL plugins under
  [biome-plugins](../biome-plugins). The [lint runner](../scripts/biome-lint.ts) fails on every
  diagnostic, including information. A warning in the default configuration would block delivery.

## 1. Make rare states and narrow layouts easy to inspect

Add [state-machine](https://interfaces.dev/skills/state-machine) and
[viewport-audit](https://interfaces.dev/skills/viewport-audit) as explicitly invoked project skills.
Review the upstream revision, record it in the skills README and [lockfile](../skills-lock.json),
and retain its license. Record separate revisions if the existing skills stay at their current pin.
Keep OpenBot-specific instructions in a short project review guide linked from the skills README.

**Inspect states.** Start with one approval card. Read its actual state model and render the production
component with deterministic fixture data, using the existing browser test setup. Show pending,
allowed once and denied together. Include submission in progress and failure only where the component
supports them. Label each scenario and provide a way to repeat it without sending a real approval.
Use the same fixtures to inspect long tool names and missing optional fields. Keep the harness out of
production routes and bundles. Preserve a regression fixture for any defect fixed.

**Inspect widths.** Start with the affected route and its open menus, sheets and dialogs. Use a local
test account. Check 320, 390, 768 and 1280 CSS pixels, plus either side of a breakpoint where behavior
changes. Include light and dark mode, a customer skin and 200% text resize. Check for sideways page
scrolling, clipped actions, overlapping content and unreachable focus. Allow intentional scrolling
inside code or table regions. A whole-app sweep requires explicit scope. Skip destructive actions and
record any route, state or browser that could not be reached.

**Review a change.** Use the existing [interface-review](../.claude/skills/interface-review/SKILL.md)
on the diff. Use `break-ui` for hostile content and `better-accessibility` for keyboard order, focus
return, accessible names and announcements. Check the actual flow in Chrome and Safari. A screenshot
cannot establish what a screen reader announced. Record the browser and assistive technology used
or mark that check unverified. For each regression give the affected state, reproduction steps,
expected and observed behavior, and relevant screenshot or test. Keep unrelated findings separate.

| When reviewing | What to take from Interfaces | What OpenBot decides |
| --- | --- | --- |
| Rows and dialogs | Which children shrink, how long text wraps, when grids overflow | [Screen layout](../.claude/skills/openbot-screen-layout/SKILL.md) owns composition and sizing |
| Settings and errors | Describe the enabled state, name link destinations, give a recovery action | [Copy](../.claude/skills/openbot-copy/SKILL.md) owns vocabulary and voice |
| Type, color and motion | Check readability, contrast, focus and reduced motion | Existing tokens, primitives and motion conventions govern fixes |

**Acceptance.** A second contributor can reproduce the three approval states without network writes,
open the same surface at phone and desktop widths, and identify a deliberately introduced clipping
defect in a temporary fixture. The report distinguishes observed failures from untested cases.
No temporary route, seeded defect or demo toggle ships.

## 2. Pilot five Outtrue checks

Use a separate pilot configuration and an explicit Bun command, proposed as `bun run lint:ui:pilot`.
Limit it to hand-written web app TSX, including shared primitives. Exclude generated files, tests,
demos used only by the harness, mobile and Desktop. Keep the normal lint command unchanged until
individual rules qualify. Run the skill work and pilot independently.

| Rule | Example that should report | Example that should pass |
| --- | --- | --- |
| [icon-button-label](https://interfaces.dev/lint-rules/primitives) | An icon-only OpenBot Button with no accessible name | Button named by an aria-label or visually hidden text |
| [no-hidden-focusable](https://interfaces.dev/lint-rules/accessibility) | An enabled button inside an aria-hidden container | A disabled button or a subtree made inert |
| [no-hidden-live-region](https://interfaces.dev/lint-rules/accessibility) | A polite status region with display none | A visually hidden status region available to assistive technology |
| [overlay-fits-viewport](https://interfaces.dev/lint-rules/layout) | A fixed centered dialog with unbounded height and no scrolling | A bounded dialog with a scrollable body |
| [no-transition-all](https://interfaces.dev/lint-rules/motion) | A literal transition-all class, including a hover variant | Explicit transition-colors or unrelated prose |

### Implementation boundaries

1. Check native Biome rules and existing OpenBot tests first. Record overlap and skip redundant ports.
   Pin the Outtrue reference version and record the upstream source and MIT notice for adapted code.
   Use [upstream](https://github.com/jakubkrehel/outtrue) fixtures to compare behavior. Document each
   intentional difference, especially custom components and responsive labels.
2. Prefer GritQL for simple syntax matches. Use a [Biome JavaScript plugin](https://biomejs.dev/linter/plugins/)
   for checks that need JSX traversal or class parsing. Keep both under `biome-plugins/`. The pinned
   Biome 2.6.10 ran a minimal JSX attribute diagnostic in isolation. That proves plugin loading only.
   The JavaScript API is in developer preview, so rerun the fixture suite on every Biome upgrade.
3. Cover literal classes, static branches of `cn()`, responsive variants and OpenBot wrappers where
   their behavior is known. Treat unresolved spreads, runtime labels and external styles as unknown.
   Document blind spots. Never infer a missing label solely from an unresolved expression.
4. Exercise each rule through the actual Biome CLI with passing, failing and ambiguous TSX fixtures.
   Assert the rule identifier, source location and a useful repair hint. A missing plugin, crash or
   failed scan must produce a failing pilot command. Do not automatically rewrite UI code.

### Decide per rule

Run against a recorded commit. Publish counts of files scanned, findings, confirmed defects, false
positives, unresolved cases and duplicates of existing checks. Compare elapsed time with ordinary
Biome lint over the same paths using the median of three runs. Include representative misses from
the fixture comparison. A clean scan alone does not demonstrate useful coverage.

Promote a rule only after it catches its seeded failures, passes the accepted and ambiguous examples,
adds coverage, and has no unresolved findings or known false positives on the target tree. Review
the measured runtime cost before promotion. Fix existing violations separately or narrow the rule
to cases it can prove. Keep noisy or costly rules out of the default configuration. Do not expand
allowlists or lower lint severity to make the rollout pass.

For each promoted rule, demonstrate that `bun run lint` fails on a temporary regression and passes
after reverting it. Confirm the existing browser, token, color and appearance checks still run.
If a Biome upgrade breaks a plugin, isolate the affected rule and retain its fixtures and existing
test coverage while repairing it.

## Follow-up decisions

After the pilot, record **adopt**, **revise** or **drop** for each rule with supporting evidence.
Consider dialog naming, stable announcements, reduced motion and primitive reuse next. Moving a
[UI appearance check](../app/tests/ui-look-rules.ts) into lint requires demonstrated parity and a
separate decision. A full Outtrue port, design system changes and native app coverage are outside
this proposal.
