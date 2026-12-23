# OpenBot UI lint pilot results

## Scan

Scanned 1,037 hand-written web app TSX files at `b6d375a5d31ec15d03f372ffe3f6425c3baa1769` with
the pilot implementation in this branch. The pilot ran outside the default lint configuration.
Pilot files and tests did not alter the scanned source. The linter was Biome 2.6.10 and the Outtrue
reference was [v1.1.1](https://github.com/jakubkrehel/outtrue/tree/v1.1.1) at
`b29344d7aa37095110a4097f88dc1224fe324be8`. The upstream MIT notice is included.
[Config](../biome.ui-pilot.json) · [Plugin](../biome-plugins/ui-pilot.js) ·
[License](../biome-plugins/OUTTRUE-LICENSE)

| Rule | Findings | Confirmed rule violations | False positives | Unresolved findings | Duplicate findings | Decision |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `icon-button-label` | 0 | 0 | 0 | 0 | 0 | Revise. Exercise real wrappers and responsive labels before CI. |
| `no-hidden-focusable` | 0 | 0 | 0 | 0 | 0 | Revise. Test known React portal and list patterns in addition to direct JSX ancestry. |
| `no-hidden-live-region` | 0 | 0 | 0 | 0 | 0 | Revise. Try an actual chat or progress announcement that uses conditional styling. |
| `overlay-fits-viewport` | 0 | 0 | 0 | 0 | 0 | Revise. Validate the few raw Tailwind patterns against the real overlay components and their CSS. |
| `no-transition-all` | 1 | 1 | 0 | 0 | 0 | Revise. The one finding involves a shared primitive. Review affected animation properties and settle the primitive change before enabling the rule. |

The Badge primitive's base `cva()` class applies transitions to all properties. That is a
confirmed use of the prohibited class. The source scan did not establish a user-visible defect.
The table counts reported findings. Runtime expressions skipped by the pilot are outside these
counts. [Badge](../app/src/components/ui/badge.tsx:30)

Same inputs, three CLI runs each, wall-clock median on macOS arm64. Ordinary Biome lint took
503 ms (641, 500, 503). The pilot took 468 ms (481, 468, 456). Both emitted JSON and showed
error-level diagnostics. These are separate configurations and the pilot time is the approximate
cost of an extra invocation. It does not measure the incremental cost of adding a rule to
CI. To repeat, pass the same files to both configs and use
`biome lint --config-path <config> --diagnostic-level=error --reporter=json --max-diagnostics=none <files>`.

## Coverage and differences

- Native Biome checks `aria-hidden` on the focusable DOM element itself. The pilot looks for a
  hidden ancestor or a known OpenBot Button wrapper. It leaves callback-generated subtrees,
  including Outtrue's `items.map()` fixture, unresolved because the direct JSX ancestry is
  insufficient. [Biome rule](https://biomejs.dev/linter/rules/no-aria-hidden-on-focusable/)
- The icon rule resolves imported OpenBot Buttons and aliases and recognizes Lucide icons,
  inline SVG and icon-named children. Text in a `hidden sm:inline` span does not supply a
  phone label. The pilot does not calculate all responsive combinations or model arbitrary
  component implementations. An `inline max-lg:hidden` pattern from upstream is one miss.
- The live-region rule checks local semantic roles and explicit ARIA and inline hiding. It
  recognizes common Tailwind hiding and reveal utilities. It leaves external CSS, unresolved
  spreads and dynamic styles to rendered review.
- The overlay rule checks the common translated panel and fixed inset centering patterns. It
  recognizes a scrollable bounded direct panel. It does not infer centering from external CSS,
  or resolve alternate wrappers, e.g. a React component that decides its own dialog body height.
- The transition rule covers JSX classes, literal branches and imported `cva()` base classes.
  It does not read inline transition styles or follow shared constants as Outtrue does. It
  recommends an explicit property without guessing which properties should animate.

All five checks need context beyond a literal syntax match, such as JSX attributes and ancestry,
class variants, or imported component identity. They share a small JavaScript plugin. Existing
GritQL rules remain in use for simpler syntax matches. The CLI fixture test guards the pilot
against regressions in Biome's developer-preview plugin API. The five upstream suites passed
52 tests on the pinned release. The local tests verify selected equivalent cases, app wrappers,
ambiguous inputs, file exclusions and plugin-load failure. [Upstream tests](https://github.com/jakubkrehel/outtrue/tree/v1.1.1/src) ·
[Local CLI test](../scripts/ui-lint-pilot.test.ts)

No pilot rule met the bar for promotion. Keep the existing browser and appearance checks.
[UI review guide](../docs/ui-review.md)

## Approval walkthrough

At the default text size, the three approval states fit the tested widths in light and dark mode.
The submitting and failed states were also exercised at 390 px with a delayed local failure.
At 200% root text size with the OpenFuse skin, Chromium and WebKit showed 320 px of page overflow
at 320 px viewport width and 250 px at 390 px. The app body has a `20rem` minimum width, which
becomes 640 px when the root font doubles. The pending approval action itself was still in bounds.
This is a page reflow finding and can be reproduced with the review command. Assistive-technology
announcements and Safari itself were outside this run. [Theme CSS](../app/src/theme.css:119) ·
[Review command](../docs/ui-review.md)
