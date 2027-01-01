import { describe, test } from "bun:test";
import {
  BILLING_WORLDS,
  fakeServerForEveryTest,
  walkEveryBillingPage,
} from "./billing-every-page-walk";
import { DESKTOP_WIDTH } from "./every-page-walk";

/*
 * A FAILED PAYMENT IS SAID ON EVERY PAGE OF THE NEW DESIGN TOO.
 *
 * OpenBot 1.5 ships the new design, so its pages get the walk today's design gets
 * (billing-every-page.test.tsx), in a file of its own so the two walks run side by side: the server
 * offers the new design, every page behind sign-in is visited, the bar is there once on each, and
 * each opens, or is an old address, or is named for the new design with what sends it on.
 */

/*
 * At the design's desktop width. A side panel stays open across pages (side-panel.tsx), and under
 * 1120px it is a sheet that makes the page behind it inert, the bar with it, as a modal should: the
 * walk opens Explore Bots at /agents and would read every page after it through that sheet.
 */
fakeServerForEveryTest(DESKTOP_WIDTH);

describe("every page, in the new design", () => {
  test.each(BILLING_WORLDS)(
    "%s: the bar is there once, and the page asked for opens",
    (_what, licensed, said) => walkEveryBillingPage("new", licensed, said),
    600_000,
  );
});
