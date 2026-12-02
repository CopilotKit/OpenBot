import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { PluginLogo } from "@/components/plugins/plugin-logo";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

test("a missing or broken logo uses the plug, and a new URL can load", () => {
  const view = render(<PluginLogo />);
  expect(view.container.querySelector("svg")).not.toBeNull();
  view.rerender(<PluginLogo logo="https://example.com/logo.svg" />);
  const image = view.container.querySelector("img");
  if (!image) throw new Error("Expected the app logo");
  expect(image.getAttribute("src")).toBe("https://example.com/logo.svg");
  fireEvent.error(image);
  expect(view.container.querySelector("img")).toBeNull();
  expect(view.container.querySelector("svg")).not.toBeNull();
  view.rerender(<PluginLogo logo="https://example.com/new-logo.svg" />);
  expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
    "https://example.com/new-logo.svg",
  );
});

test("an app's logo sits on a white tile in dark mode, so a black mark like GitHub's still shows", () => {
  const view = render(<PluginLogo logo="https://example.com/github.svg" />);
  expect(view.container.querySelector("img")?.className).toContain(
    "dark:bg-white",
  );
});

/*
 * FROM DAVE'S REVIEW: in WebKit, a lazy logo sometimes never started loading and fired no error,
 * so its tile stayed blank and the fallback never took over. A logo loads at once.
 */
test("a logo loads at once, never lazily", () => {
  const view = render(<PluginLogo logo="https://example.com/logo.svg" />);
  expect(view.container.querySelector("img")?.getAttribute("loading")).toBe(
    "eager",
  );
});
