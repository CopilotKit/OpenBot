import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { Stage } from "@/components/onboarding/stage";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";

/**
 * In OpenBot Desktop on macOS the window can be dragged by onboarding's top strip.
 *
 * The Mac window's title bar is an overlay, so the page has to say where a press moves the window.
 * The desktop runs `OVERLAY_TITLE_BAR_PAGE` (desktop/src-tauri/src/main.rs) in OpenBot's page on
 * macOS only, and it marks each `data-desktop-drag` element with `data-tauri-drag-region`.
 * Onboarding has no sidebar, so the stage offers a strip of its own along the top, drawn only under
 * that overlay, with nothing inside it: a press on it drags, and every button stays a button.
 */

const script = (() => {
  const source = readFileSync(
    new URL("../../desktop/src-tauri/src/main.rs", import.meta.url),
    "utf8",
  );
  const found = source.match(
    /const OVERLAY_TITLE_BAR_PAGE: &str = r#"([\s\S]*?)"#;/,
  );
  if (!found?.[1]) throw new Error("OVERLAY_TITLE_BAR_PAGE is not in main.rs");
  return found[1];
})();

const DRAG = "data-tauri-drag-region";

beforeAll(() => GlobalRegistrator.register({ width: 1000, height: 800 }));
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.desktopTitlebar;
  // The script runs once per page; each test is a page of its own.
  delete (window as { __openbotOverlayTitleBar?: boolean })
    .__openbotOverlayTitleBar;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

/**
 * The stage, in today's design or in the new one (its first-visit card), as the server's answer
 * (`redesign`) decides; nothing else is asked of the server.
 */
const stage = (redesign: boolean) => {
  setCurrentOrganization("default");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  client.setQueryData(redesignQueryOptions().queryKey, redesign);
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return (
    <QueryClientProvider client={client}>
      <Stage>
        <h1>Welcome to OpenBot</h1>
        <button type="button">Continue</button>
      </Stage>
    </QueryClientProvider>
  );
};

for (const [design, redesign] of [
  ["today's design", false],
  ["the new design", true],
] as const) {
  test(`${design}: without the desktop's macOS script, as on Windows or in a browser, nothing drags`, () => {
    const view = render(stage(redesign));
    expect(view.container.querySelectorAll(`[${DRAG}]`)).toHaveLength(0);
  });

  test(`${design}: the desktop's macOS script makes the stage's top strip the drag handle, and nothing else`, async () => {
    new Function(script)();
    const view = render(stage(redesign));
    await nextFrame();
    await nextFrame();

    expect(document.documentElement.dataset.desktopTitlebar).toBe("overlay");
    // The new design's card is drawn, or today's stage: the one the server's answer gives.
    expect(
      view.container.querySelectorAll("[data-first-visit]").length > 0,
    ).toBe(redesign);
    const marked = document.querySelectorAll(`[${DRAG}]`);
    expect(marked).toHaveLength(1);
    const strip = marked[0] as HTMLElement;
    // Bare: only a press on the strip itself drags, and it holds nothing to press.
    expect(strip.getAttribute(DRAG)).toBe("");
    expect(strip.children).toHaveLength(0);
    // Drawn only under the overlay title bar.
    expect(strip.className).toContain(
      "in-data-[desktop-titlebar=overlay]:block",
    );
    expect(
      view.getByRole("button", { name: "Continue" }).hasAttribute(DRAG),
    ).toBe(false);
  });
}
