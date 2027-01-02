import { describe, expect, test } from "bun:test";
import { act, waitFor, within } from "@testing-library/react";
import { queryClient } from "@/query-client";
import {
  fakeServerForEveryTest,
  openApp,
  settled,
  world,
} from "./billing-every-page-walk";
import { DESKTOP_WIDTH, pagesBehindSignIn } from "./every-page-walk";
import { settleReactWork } from "./settle-react-work";

/*
 * A CONTROL THAT GOES TO ANOTHER ADDRESS IS A LINK, ON EVERY SETTINGS SCREEN, ON A PHONE AND ON A
 * DESKTOP.
 *
 * Links navigate, buttons act (WAI-ARIA APG, the Link and Button patterns; MDN, the ARIA button
 * role). A Back, a "New skill", a row's arrow drawn as a `Button` around a router `Link` came out as
 * an anchor with an address and `role="button"`: a screen reader said "button" for a way to another
 * page, left it out of its list of links, and a middle click or "open in new tab" had nothing to
 * open. Notifications' Back to Settings on a phone was one, and every other drawn the same way was
 * too (components/ui/button.tsx says why and how).
 *
 * The app as it ships (its route tree, its frames, the new design 1.5 ships), against the billing
 * walk's fake server, opens every page under /settings and /admin at a phone's width and at the
 * desktop's, and no element with an address says it is a button. A page that breaks the rule fails
 * by name, with what the control says and where it goes.
 */

/** A person's Settings and the organization's, drawn in the same frame. */
const SETTINGS = ["/settings", "/admin"];
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: DESKTOP_WIDTH, height: 900 };
type Viewport = typeof PHONE;

fakeServerForEveryTest(DESKTOP_WIDTH);

const viewport = (size: Viewport) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: Viewport) => void };
    }
  ).happyDOM.setViewport(size);

/*
 * happy-dom answers a media query list ("a, b") as never matching, where a browser matches it when
 * any of its queries does; the design's phone query is such a list (message-box.tsx `PHONE_QUERY`),
 * so each of its queries is asked on its own, as approvals-menu.test.tsx does.
 */
function matchListsAsABrowserDoes(): () => void {
  const own = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = own.call(window, query);
    const each = query.split(",").map((one) => own.call(window, one.trim()));
    if (each.length < 2) return list;
    Object.defineProperty(list, "matches", {
      get: () => each.some((one) => one.matches),
    });
    return list;
  };
  return () => {
    window.matchMedia = own;
  };
}

/** Every element with an address that a screen reader is told is a button, with what it says. */
function linksSaidToBeButtons(page: string): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[href][role="button"]'),
  ].map(
    (element) =>
      `${page}: "${element.getAttribute("aria-label") ?? element.textContent?.trim()}" -> ${element.getAttribute("href")}`,
  );
}

async function walkSettings(size: Viewport) {
  world.redesign = true;
  const restore = matchListsAsABrowserDoes();
  viewport(size);
  try {
    const app = openApp("/settings");
    await settled(app);
    const pages = pagesBehindSignIn()
      .map(({ page }) => page)
      .filter((page) =>
        SETTINGS.some((top) => page === top || page.startsWith(`${top}/`)),
      );
    // The walk reaches the screen the report was about, and enough others to mean something.
    expect(pages).toContain("/settings/notifications");
    const found: string[] = [];
    let backToSettings = false;
    for (const page of pages) {
      let went = false;
      act(() => {
        void app.router
          .navigate({ to: page, replace: true } as never)
          .then(() => {
            went = true;
          });
      });
      await waitFor(() => expect(went).toBe(true), { timeout: 10_000 });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0), {
        timeout: 5_000,
      });
      await settleReactWork();
      found.push(...linksSaidToBeButtons(page));
      // The report's own control: Notifications' Back to Settings is there, and is a link.
      if (page === "/settings/notifications")
        backToSettings = within(document.body)
          .queryAllByRole("link", { name: "Settings" })
          .some((link) => link.getAttribute("href") === "/settings");
    }
    expect(found).toEqual([]);
    expect(backToSettings).toBe(true);
  } finally {
    restore();
    viewport(DESKTOP);
  }
}

describe("every settings screen, in the new design", () => {
  test(
    "on a phone, no control with an address says it is a button",
    () => walkSettings(PHONE),
    600_000,
  );
  test(
    "on a desktop, no control with an address says it is a button",
    () => walkSettings(DESKTOP),
    600_000,
  );
});
