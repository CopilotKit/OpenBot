import type { Page } from "playwright-core";
import { waitUntil } from "../../tests/support/wait-until";

/**
 * Until nothing on the page is moving, for the browser tests that measure or photograph a screen.
 *
 * Those tests draw the page first and add its stylesheet after, so the styles arrive on elements
 * already drawn and start the transitions they declare: a dialog slides from where it sat unstyled
 * to the middle of the window, a button fades from the browser's own colour to its own, rows ease
 * in. Styled, a row that measures itself lays out again, and what it draws then may move too. A
 * fixed wait (a `waitForTimeout` of 400ms) guessed how long that takes, and under a full CI run
 * (eight files at once, Chromium and WebKit each) it sometimes guessed short, so the test read the
 * screen mid-move and failed. This waits for the page itself to say it is done instead.
 *
 * Still means, for three frames in a row: no animation or transition that ends is running, and no
 * element's box (where it is laid out, and its size) has changed. Endless animations (a spinner, a
 * shimmer) and ones driven by scrolling (the transcript's scroll fade) never end on their own, so
 * they do not count; waiting on a scroll-driven one's `finished` never returns, because its
 * timeline is the scroller, not time. Boxes are read as laid out, before transforms, so an orb that
 * breathes by scaling itself every frame does not keep the page from being still.
 *
 * AND NO READ ON ITS WAY. A screen drawn from the server is not done while one of its reads is still
 * out: the answer lands and the screen draws again. Between a read leaving and its answer, nothing
 * moves, so three quiet frames said "still" over a screen about to change. Worse, a read that fails
 * is retried after a second (TanStack Query's retry, query-client.ts) and only then fails, and a
 * screen that draws something else on a failure swapped its whole card a second after it looked
 * done. FOUND IN CI (issues #3740, #3742, #3745, and PR #3699): the app-access card in
 * cards-fit-the-chat, whose reads the test's server didn't answer, was measured and scrolled as its
 * live card, then replaced by the Connect card it falls back to: "Element is not attached to the
 * DOM", in four of its sixteen variants, at random. So still also means no read is fetching, a
 * retry's wait included, on the page's query client (`window.__TANSTACK_QUERY_CLIENT__`: the app's,
 * set by query-client.ts, or a fixture's own, set by ./watched-query-client). It is TanStack Query's
 * own test advice, waiting for the query to settle rather than for a time
 * (https://tanstack.com/query/latest/docs/framework/react/guides/testing), and Playwright's: wait
 * for what the page says, never for the network to go quiet (`networkidle` is discouraged,
 * https://playwright.dev/docs/api/class-page#page-wait-for-load-state).
 *
 * A test that holds a read on purpose, to look at the screen while it waits, says so with
 * `{ heldReads: true }`, and only the moving is waited for.
 *
 * It has no deadline of its own (tests/support/wait-until.ts says why): each frame is read in the
 * page, one call at a time, and the test's own limit ends a page that never stops, with what kept
 * moving, or which read never came back, written beside the test's timeout rather than the screen
 * measured mid-move. A read the test's server never answers keeps it from settling: answer it, or
 * pass `{ heldReads: true }` where holding it is the point.
 */
export async function still(
  page: Page,
  { heldReads = false }: { heldReads?: boolean } = {},
): Promise<void> {
  // A font that lands lays the text out again.
  await page.evaluate(() => document.fonts.ready);
  let quiet = 0;
  let moving = "";
  let first = true;
  await waitUntil(
    async () => {
      const now = await page.evaluate(frameMoving, { first, heldReads });
      first = false;
      if (now === null) quiet += 1;
      else {
        quiet = 0;
        moving = now;
      }
      return quiet >= 3;
    },
    () =>
      `the page to stop moving and its reads to come back${moving ? ` (last seen: ${moving})` : ""}`,
    { every: 0 },
  );
}

/**
 * Runs in the page: waits a frame, then says what moved since the last call (an animation or
 * transition that ends, still running, or an element whose box changed) and which reads are still
 * on their way, or null when nothing is. `first` takes the boxes to compare against before the
 * frame; `heldReads` leaves the reads out.
 */
async function frameMoving({
  first,
  heldReads,
}: {
  first: boolean;
  heldReads: boolean;
}): Promise<string | null> {
  type Boxes = (readonly [HTMLElement, string])[];
  const kept = window as unknown as { __stillBoxes?: Boxes };
  const name = (node: Element | null) => {
    if (!node) return "nothing";
    const classes = [...node.classList].slice(0, 3).join(".");
    return classes ? `${node.localName}.${classes}` : node.localName;
  };
  /** Every element's laid-out box, in document order. */
  const boxes = (): Boxes =>
    [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => element instanceof HTMLElement)
      .map(
        (element) =>
          [
            element,
            `${element.offsetLeft},${element.offsetTop},${element.offsetWidth},${element.offsetHeight}`,
          ] as const,
      );
  /** The page's query client, where it has one. */
  const client = (
    window as unknown as {
      __TANSTACK_QUERY_CLIENT__?: {
        getQueryCache(): {
          findAll(filters: { fetchStatus: "fetching" }): {
            queryKey: readonly unknown[];
          }[];
        };
      };
    }
  ).__TANSTACK_QUERY_CLIENT__;
  const before = first || !kept.__stillBoxes ? boxes() : kept.__stillBoxes;
  await new Promise<void>((done) => requestAnimationFrame(() => done()));
  const running = document
    .getAnimations()
    .filter(
      (animation) =>
        animation.playState === "running" &&
        animation.timeline === document.timeline &&
        Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)),
    );
  const now = boxes();
  kept.__stillBoxes = now;
  /** The reads still on their way, by key: asked, or waiting to be asked again after a failure. */
  const reads =
    heldReads || !client
      ? []
      : client
          .getQueryCache()
          .findAll({ fetchStatus: "fetching" })
          .map((query) => JSON.stringify(query.queryKey));
  /** The first element whose box is not where it was, or null when none moved. */
  const shift = (() => {
    if (before.length !== now.length)
      return `elements came or went (${before.length} then ${now.length})`;
    const index = now.findIndex(
      ([element, box], at) =>
        before[at]?.[0] !== element || before[at]?.[1] !== box,
    );
    if (index < 0) return null;
    const [element, box] = now[index] as (typeof now)[number];
    return `${name(element)} moved from ${before[index]?.[1]} to ${box}`;
  })();
  if (running.length === 0 && shift === null && reads.length === 0) return null;
  return [
    ...running.map((animation) => {
      const target =
        animation.effect instanceof KeyframeEffect
          ? animation.effect.target
          : null;
      const what =
        animation instanceof CSSTransition
          ? `a transition of ${animation.transitionProperty}`
          : animation instanceof CSSAnimation
            ? `the animation ${animation.animationName}`
            : "an animation";
      return `${what} on ${name(target)}`;
    }),
    ...(shift ? [shift] : []),
    ...reads.map((key) => `a read of ${key} still on its way`),
  ].join(", ");
}
