import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { tabAt, tabBarOnPage } from "@/components/redesign-phone/phone-shell";
import {
  type PhoneTab,
  PhoneTabBar,
} from "@/components/redesign-phone/tab-bar";

/*
 * The phone's tab bar: four places in a nav named OpenBot, the current one said to be the page, the
 * Inbox's number said as words, and a tab only ever reports which place was asked for. It shows at
 * Home and the Inbox, and in the Subthreads and Bots lists; never in a conversation.
 */

beforeAll(() => GlobalRegistrator.register({ width: 390, height: 844 }));
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

function draw(current: PhoneTab | null, onTab: (tab: PhoneTab) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PhoneTabBar current={current} forReview={7} onTab={onTab} />
    </QueryClientProvider>,
  );
}

test("four places in a nav named OpenBot, the current one marked as the page", () => {
  const view = draw("inbox", () => {});
  const nav = view.getByRole("navigation", { name: "OpenBot" });
  const tabs = Array.from(nav.querySelectorAll("button"));
  expect(tabs.map((tab) => tab.dataset.phoneTab)).toEqual([
    "subthreads",
    "bots",
    "inbox",
    "account",
  ]);
  expect(
    view.getByRole("button", { name: "Inbox" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    view.getByRole("button", { name: "Bots" }).getAttribute("aria-current"),
  ).toBeNull();
});

test("the Inbox's number is said as words, not read out as a bare digit", () => {
  const view = draw(null, () => {});
  const inbox = view.getByRole("button", { name: "Inbox" });
  const said = document.getElementById(
    inbox.getAttribute("aria-describedby") ?? "",
  );
  expect(said?.textContent).toBe("7 for review");
  expect(
    inbox.querySelector("[data-phone-tab-badge]")?.getAttribute("aria-hidden"),
  ).toBe("true");
});

test("a tab reports its place and puts the focus in no text field", () => {
  const asked: PhoneTab[] = [];
  const view = draw(null, (tab) => asked.push(tab));
  for (const name of ["Subthreads", "Bots", "Inbox", "Account"])
    view.getByRole("button", { name }).click();
  expect(asked).toEqual(["subthreads", "bots", "inbox", "account"]);
  expect(
    document.activeElement?.matches("input, textarea, [contenteditable]"),
  ).toBe(false);
});

test("the tab bar's places: Home, the Inbox and Settings on the page, the lists their own, never a conversation or a page opened from a tab", () => {
  expect(tabBarOnPage("/")).toBe(true);
  expect(tabBarOnPage("/inbox")).toBe(true);
  expect(tabBarOnPage("/inbox/")).toBe(true);
  expect(tabBarOnPage("/settings")).toBe(true);
  expect(tabBarOnPage("/channel/abc")).toBe(false);
  // A page opened from a tab has its Back and the whole screen, as the design's phone scenes do.
  expect(tabBarOnPage("/inbox/findings/i-1")).toBe(false);
  expect(tabBarOnPage("/settings/notifications")).toBe(false);
  expect(tabBarOnPage("/admin")).toBe(false);
  expect(tabAt("/inbox", null)).toBe("inbox");
  // A finding's page is under Inbox, so Inbox stays the current tab there.
  expect(tabAt("/inbox/findings/i-1", null)).toBe("inbox");
  expect(tabAt("/", null)).toBeNull();
  expect(tabAt("/", "chats")).toBe("subthreads");
  expect(tabAt("/channel/abc", "bots")).toBe("bots");
});
